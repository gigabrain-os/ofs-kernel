// The mutation run: npm run mutate [-- src/host/feeds.mjs ...]
// One source file at a time, the smallest first. Stryker saves its results when it ends, so a stop
// costs one file, and a file that finished is not repeated. Results: reports/mutation/.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";

const ROOT = join(import.meta.dirname, "../..");
const OUT = join(ROOT, "reports/mutation");
const COPIES = join(ROOT, ".stryker-tmp");
process.chdir(ROOT);
mkdirSync(OUT, { recursive: true });

const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".mjs"))
  .map((name) => join("src", name))
  .toSorted((a, b) => statSync(a).size - statSync(b).size);
const chosen = process.argv.slice(2);

for (const file of chosen.length > 0 ? chosen : sources) {
  console.log(`${new Date().toLocaleTimeString()} ${file}`);
  // The mutated copy is a folder in COPIES, and the tests read ../packet from there.
  mkdirSync(COPIES, { recursive: true });
  try {
    symlinkSync(join(ROOT, "../packet"), join(COPIES, "packet"), "dir");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
  }
  const { status } = spawnSync("npx", ["stryker", "run", "--mutate", file], {
    env: { ...process.env, MUTATION_OUT: OUT },
    stdio: "inherit",
  });
  if (status !== 0) process.exit(status ?? 1);
}

/** @typedef {{status: string, mutatorName: string, replacement?: string, location: {start: {line: number}}}} Mutant */
/** @type {{files: Record<string, {source: string, mutants: Mutant[]}>}} */
const report = JSON.parse(readFileSync(join(OUT, "mutation.json"), "utf8"));
const lines = Object.entries(report.files).flatMap(([file, { source, mutants }]) => {
  const left = mutants.filter(({ status }) => status !== "Killed");
  const text = source.split("\n");
  return [
    `${file}: ${mutants.length - left.length} of ${mutants.length} caught`,
    ...left.map(({ status, mutatorName, replacement, location: { start } }) => {
      const code = text[start.line - 1]?.trim();
      return `  ${status} ${start.line} ${mutatorName}: ${code} => ${JSON.stringify(replacement)}`;
    }),
  ];
});
writeFileSync(join(OUT, "summary.txt"), `${lines.join("\n")}\n`);
console.log(`${new Date().toLocaleTimeString()} done: ${join(OUT, "summary.txt")}`);
