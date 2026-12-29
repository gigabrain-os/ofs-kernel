import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

// F03: finished tasks are reported as held.
await test("a finished task carries no unbound error under another binding", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const human = {};
  const first = await open({ ...wiring(), home, human });
  const done = await first.send(start(dir, "done"));
  const events = await until(first, done.id);
  const { gate } = await first.read(done.id);
  await first.send({ kind: "answer", key: "a", id: done.id, gate: gate.id, text: "go" }, human);
  await until(first, done.id, events.length);
  const stopped = await first.send(start(dir, "stopped"));
  await first.send({ kind: "cancel", key: "c", id: stopped.id }, human);
  await first.close();
  const changed = wiring();
  changed.turn.version = "2";
  const next = await open({ ...changed, home, human: {} });
  t.after(() => next.close());
  const seen = [await next.read(done.id), await next.read(stopped.id)];
  assert.deepEqual(
    seen.map((s) => [s.status, s.error?.code]),
    [["completed", undefined], ["cancelled", undefined]],
  );
});
