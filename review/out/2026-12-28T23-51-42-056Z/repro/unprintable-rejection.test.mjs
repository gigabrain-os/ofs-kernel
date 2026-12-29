// API.md: a rejected call fails the task. A rejection String() cannot convert stops the whole host.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

await test("a turn that rejects with a bare object fails its task and leaves the host open", async (t) => {
  const root = await scratch(t);
  const turn = Object.assign(async () => Promise.reject(Object.create(null)), { version: "1" });
  const api = await open({ ...wiring(), turn, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const { status, error } = await api.read(id);
  assert.deepEqual([status, error?.code], ["failed", "worker"]);
});
