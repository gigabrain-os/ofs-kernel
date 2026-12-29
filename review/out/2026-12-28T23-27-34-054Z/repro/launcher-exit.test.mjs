// README "Use from a terminal": each command is one process that opens the home, acts and closes it.
// A command that adds no event must still exit 0 through the example launcher.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../../../executor/test/support.mjs";

const ROOT = join(import.meta.dirname, "../../../../executor");

await test("the example launcher exits cleanly after a command that adds no event", async (t) => {
  const env = { ...process.env, OFS_HOME: join(await scratch(t), "home") };
  const launch = (...args) =>
    spawnSync(process.execPath, ["--no-warnings", join(ROOT, "examples/launch.mjs"), ...args], {
      env,
      encoding: "utf8",
    });
  const started = launch("start", join(ROOT, "examples/snippet"), "const a = 1");
  assert.equal(started.status, 0, started.stderr);
  const id = /task (\S+) is waiting/.exec(started.stdout)?.[1] ?? "";
  const read = launch("read", id);
  assert.match(read.stdout, /is waiting at review/);
  assert.equal(read.status, 0, `read exited ${read.status}: ${read.stderr}`);
});
