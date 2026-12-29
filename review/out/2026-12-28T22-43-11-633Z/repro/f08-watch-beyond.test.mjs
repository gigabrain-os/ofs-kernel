import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

// F08: a cursor at or past the terminal seq of a running task.
await test("watch closes after the terminal event even when after is beyond it", async (t) => {
  const root = await scratch(t);
  const human = {};
  const api = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const events = await until(api, id);
  const pending = api.watch(id, 1000).next();
  const { gate } = await api.read(id);
  await api.send({ kind: "answer", key: "a", id, gate: gate.id, text: "go" }, human);
  await until(api, id, events.length);
  const result = await Promise.race([
    pending.then((r) => (r.done ? "closed" : "yielded")),
    new Promise((r) => setTimeout(r, 500, "still open")),
  ]);
  assert.equal(result, "closed");
});
