// README "A journal that stops taking writes": the fault names why the write failed.
// SQLite itself reports the full disk here; the page cap stands in for the device.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, wiring } from "../../../../executor/test/support.mjs";

await test("a full disk is named as the reason the host stopped", async (t) => {
  const root = await scratch(t);
  const exec = DatabaseSync.prototype.exec;
  let full = false;
  t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
    if (full && sql === "BEGIN") exec.call(this, "PRAGMA max_page_count = 1");
    return exec.call(this, sql);
  });
  const api = await open({ ...wiring(), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const dir = await factory(root, FACTORIES.gated);
  full = true;
  await assert.rejects(api.send({ ...start(dir), request: "x".repeat(200_000) }), (error) => {
    assert.match(error.message, /database or disk is full/);
    return true;
  });
});
