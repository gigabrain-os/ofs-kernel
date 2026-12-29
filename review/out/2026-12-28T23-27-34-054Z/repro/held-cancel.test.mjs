// DECISIONS.md 6: a held task that is running or waiting carries error. A cancelled task is not held.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

await test("cancelling a held task returns a cancelled snapshot without an unbound error", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  await first.close();

  const changed = wiring();
  Object.assign(changed.turn, { version: "2" });
  const human = {};
  const api = await open({ ...changed, home, human });
  t.after(() => api.close());
  const cancel = { kind: "cancel", key: "stop", id };
  const cancelled = await api.send(cancel, human);
  const repeated = await api.send(cancel, human);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(repeated.error, undefined);
  assert.equal(cancelled.error, undefined, `send returned ${JSON.stringify(cancelled.error)}`);
});

await test("an answer that completes a held task returns it without an unbound error", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(
    root,
    FACTORIES.gated.replace("go | redo", "go").replace(/\n      to:\n(?:        - .*\n)+/, "\n      to: end\n"),
  );
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(dir));
  await until(first, id);
  const { gate } = await first.read(id);
  await first.close();

  const changed = wiring();
  Object.assign(changed.turn, { version: "2" });
  const human = {};
  const api = await open({ ...changed, home, human });
  t.after(() => api.close());
  const done = await api.send({ kind: "answer", key: "a", id, gate: gate?.id, text: "go" }, human);
  assert.equal(done.status, "completed");
  assert.equal(done.error, undefined, `send returned ${JSON.stringify(done.error)}`);
});
