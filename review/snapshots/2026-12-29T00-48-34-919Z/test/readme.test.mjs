import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const BOUNDARY = join(ROOT, "../packet/tests/boundary.mjs");

await test("the README states the size the boundary test measures", () => {
  const measured = spawnSync(process.execPath, [BOUNDARY, ROOT], { encoding: "utf8" });
  const { counts, total } = JSON.parse(measured.stdout);
  const readme = readFileSync(join(ROOT, "README.md"), "utf8").replaceAll(",", "");
  const said = /engine (\d+) of 600 ofs (\d+) host (\d+) cli (\d+) total (\d+) of 3000/.exec(
    readme,
  );
  assert.deepEqual(said?.slice(1).map(Number), [
    counts.engine,
    counts.ofs,
    counts.host,
    counts.cli,
    total,
  ]);
});
