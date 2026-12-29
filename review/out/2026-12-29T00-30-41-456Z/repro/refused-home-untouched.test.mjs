// DUR-5 and README.md: a refused home keeps the files and bytes it had.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { refusal, scratch, wiring } from "../../../../executor/test/support.mjs";

// Another writer, in its own process, so a kill leaves its files as a crash would.
function write(path, body) {
  const code = `const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)});
    ${body}`;
  spawnSync(process.execPath, ["--no-warnings", "-e", code]);
}
const TABLE = (format) => `db.exec("CREATE TABLE t(x); PRAGMA user_version = ${format}");`;
const CUT_OFF = `db.exec("PRAGMA cache_size = 1; BEGIN EXCLUSIVE");
  db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(2_000_000));
  process.kill(process.pid, "SIGKILL");`;
const WAL = `db.exec("PRAGMA journal_mode = WAL");`;

async function contents(home) {
  const names = (await readdir(home)).toSorted();
  return Promise.all(names.map(async (name) => [name, (await readFile(join(home, name))).toString("base64")]));
}

async function refusedUnchanged(t, prepare) {
  const home = join(await scratch(t), "home");
  await mkdir(home);
  await prepare(join(home, "journal.db"));
  const before = await contents(home);
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("unsupported"));
  const after = await contents(home);
  assert.deepEqual(after.map(([name]) => name), before.map(([name]) => name), "the same files");
  assert.ok(JSON.stringify(after) === JSON.stringify(before), "the same bytes");
}

await test("format 2 with a transaction cut off", (t) =>
  refusedUnchanged(t, (path) => {
    write(path, TABLE(2));
    write(path, CUT_OFF);
  }));

await test("format 2 in write-ahead mode, closed cleanly", (t) =>
  refusedUnchanged(t, (path) => write(path, WAL + TABLE(2))));

await test("format 2 with a write-ahead log and no -shm file", (t) =>
  refusedUnchanged(t, async (path) => {
    write(path, `${WAL}${TABLE(2)} process.kill(process.pid, "SIGKILL");`);
    await rm(`${path}-shm`);
  }));
