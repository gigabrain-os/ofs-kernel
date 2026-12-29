import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

// F06: progress is lost when the task ends while the watcher still replays.
await test("a watcher gets every progress item reported after its first item", async (t) => {
  const root = await scratch(t);
  let running;
  const script = (x) => {
    if (x.kind === "judge") return { yes: x.prompt.startsWith("The work is done") };
    return new Promise((resolve) => {
      running = { report: x.report, finish: () => resolve({ text: "done" }) };
    });
  };
  const api = await open({ ...wiring(script), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.looping)));
  const feed = api.watch(id);
  const seen = [(await feed.next()).value];
  while (running === undefined) await new Promise((r) => setTimeout(r, 5));
  running.report({ note: "half" });
  running.finish();
  while ((await api.read(id)).status !== "completed") await new Promise((r) => setTimeout(r, 5));
  for (let item = await feed.next(); !item.done; item = await feed.next()) seen.push(item.value);
  assert.equal(seen.filter((item) => item.type === "progress").length, 1);
});
