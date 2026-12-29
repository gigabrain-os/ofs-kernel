// src/cli/main.mjs keyOf: "pass --key to make a retry idempotent". API.md: an exact duplicate
// returns the current snapshot without another effect.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { FACTORIES, factory, scratch } from "../../../../executor/test/support.mjs";

const LAUNCHER = join(import.meta.dirname, "../../../../executor/test/launcher.mjs");

await test("repeating an answer with the same --key returns the task", async (t) => {
  const root = await scratch(t);
  const env = { ...process.env, OFS_HOME: join(root, "home") };
  const ofs = (...args) =>
    spawnSync(process.execPath, ["--no-warnings", LAUNCHER, ...args], { env, encoding: "utf8" });
  const dir = await factory(root, FACTORIES.gated);
  const id = /task (\S+) is waiting/.exec(ofs("start", dir, "write").stdout)?.[1] ?? "";
  const first = ofs("answer", id, "go", "--key", "k1");
  assert.match(first.stdout, /is completed/, first.stderr);
  const again = ofs("answer", id, "go", "--key", "k1");
  assert.equal(again.status, 0, again.stderr);
});
