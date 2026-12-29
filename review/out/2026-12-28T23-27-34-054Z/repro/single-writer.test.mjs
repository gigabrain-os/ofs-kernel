// DUR-3 / BUILD.md 5: one writer per home. A refused open() in the owning process must leave the
// owner's lock in place, so that another process is still refused.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { refusal, scratch, wiring } from "../../../../executor/test/support.mjs";

const CHILD = join(import.meta.dirname, "second-writer.mjs");
const other = (home) =>
  spawnSync(process.execPath, ["--no-warnings", CHILD, home], { encoding: "utf8" }).stdout;

await test("another process is refused while the home is open", async (t) => {
  const home = join(await scratch(t), "home");
  const api = await open({ ...wiring(), home, human: {} });
  t.after(() => api.close());
  assert.equal(other(home), "conflict");
});

await test("another process is still refused after a same-process open was refused", async (t) => {
  const home = join(await scratch(t), "home");
  const api = await open({ ...wiring(), home, human: {} });
  t.after(() => api.close());
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("conflict"));
  assert.equal(other(home), "conflict", "a second process became a writer of an open home");
});
