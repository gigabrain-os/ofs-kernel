// The manifest of the lock: a hash of every file that decides whether the executor passes.
//   node lock.mjs write    record the files as they are
//   node lock.mjs verify   fail when a file was changed, added or removed since
// Covered: the tests and their types, the packet, the model, the tool configurations, this
// script and the scripts and dependencies in package.json.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";

const ROOT = import.meta.dirname;
const MANIFEST = join(ROOT, "lock.json");
const TREES = ["test", "model", "../packet"];
const FILES = [
  "types/test.d.ts",
  "lock.mjs",
  "stryker.config.json",
  "biome.json",
  "knip.json",
  "tsconfig.json",
  ".oxlintrc.json",
  ".oxlintrc.type-aware.json",
];

/** @param {string | Buffer} content @returns {string} */
function hash(content) {
  return createHash("sha256").update(content).digest("hex");
}

/** @param {string} dir @returns {string[]} */
function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesIn(path) : [path];
  });
}

/** @returns {Record<string, string>} */
function measure() {
  const paths = [
    ...TREES.flatMap((tree) => filesIn(join(ROOT, tree))),
    ...FILES.map((file) => join(ROOT, file)),
  ];
  const entries = paths.map((path) => [relative(ROOT, path), hash(readFileSync(path))]);
  const { scripts, dependencies, devDependencies } = JSON.parse(
    readFileSync(join(ROOT, "package.json"), "utf8"),
  );
  entries.push([
    "package.json#lock",
    hash(JSON.stringify({ scripts, dependencies, devDependencies })),
  ]);
  return Object.fromEntries(entries.toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

const now = measure();
if (process.argv[2] === "write") {
  writeFileSync(MANIFEST, `${JSON.stringify(now, null, 2)}\n`);
  console.log(`recorded ${Object.keys(now).length} files in lock.json`);
} else {
  /** @type {Record<string, string>} */
  const locked = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const names = [...new Set([...Object.keys(locked), ...Object.keys(now)])].toSorted();
  const changed = names.filter((name) => locked[name] !== now[name]);
  for (const name of changed) {
    console.log(
      `${locked[name] === undefined ? "added" : now[name] === undefined ? "removed" : "changed"}  ${name}`,
    );
  }
  console.log(
    changed.length === 0
      ? `the lock holds: ${names.length} files as recorded`
      : "the lock is broken",
  );
  process.exitCode = changed.length === 0 ? 0 : 1;
}
