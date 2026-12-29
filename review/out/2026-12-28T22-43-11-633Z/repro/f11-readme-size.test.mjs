import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";

// F11: the measured size stated in the README.
const ROOT = join(import.meta.dirname, "../../../..");

await test("the README states the size the boundary test measures", () => {
  const args = [join(ROOT, "packet/tests/boundary.mjs"), join(ROOT, "executor")];
  const { counts, total } = JSON.parse(spawnSync(process.execPath, args, { encoding: "utf8" }).stdout);
  const readme = readFileSync(join(ROOT, "executor/README.md"), "utf8").replaceAll(",", "");
  const said = /host (\d+) cli \d+ total (\d+)/.exec(readme);
  assert.deepEqual([Number(said[1]), Number(said[2])], [counts.host, total]);
});
