import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../../../executor/test/support.mjs";

// F10: parser errors reach stderr with Node's own code.
const CLI = join(import.meta.dirname, "../../../../executor/src/cli/main.mjs");

await test("an unknown flag is reported with an API 1 code", async (t) => {
  const env = { ...process.env, OFS_HOME: join(await scratch(t), "home") };
  const run = spawnSync(process.execPath, ["--no-warnings", CLI, "--json", "--bogus"], {
    encoding: "utf8",
    env,
  });
  assert.equal(JSON.parse(run.stderr).code, "invalid");
});
