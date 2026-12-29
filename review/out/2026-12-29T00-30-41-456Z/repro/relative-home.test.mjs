// The example launcher hands a relative --home to its workspace function, which must return an absolute path.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../../../executor/test/support.mjs";

const EXAMPLES = fileURLToPath(new URL("../../../../executor/examples", import.meta.url));

await test("a relative --home runs to the gate", async (t) => {
  const cwd = await scratch(t);
  const env = { ...process.env };
  delete env.OFS_HOME;
  const args = [join(EXAMPLES, "launch.mjs"), "--home", "named", "start", join(EXAMPLES, "snippet"), "const a = 1"];
  const out = execFileSync(process.execPath, ["--no-warnings", ...args], { cwd, env, encoding: "utf8" });
  assert.match(out, /is waiting at review/);
});
