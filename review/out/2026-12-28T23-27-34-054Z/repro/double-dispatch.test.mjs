// The consequence of the lost lock: a second process runs the call the owner is still running.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, wiring } from "../../../../executor/test/support.mjs";

const CHILD = join(import.meta.dirname, "second-writer-drive.mjs");

await test("a call the owner still runs is not started by a second process", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const wired = wiring(() => new Promise(() => {}));
  const api = await open({ ...wired, home, human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(wired.calls.map((call) => call.effect), [`${id}.1`], "the owner's call is open");
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("conflict"));
  const child = spawnSync(process.execPath, ["--no-warnings", CHILD, home, id], { encoding: "utf8" });
  assert.equal(JSON.parse(child.stdout), "conflict", `the second process ran effects ${child.stdout}`);
});
