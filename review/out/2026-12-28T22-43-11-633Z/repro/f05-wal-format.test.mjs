import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { refusal, scratch, wiring } from "../../../../executor/test/support.mjs";

// F05: a format 2 journal in WAL mode, left by a writer that died.
await test("a journal of another format is refused with its files unchanged", async (t) => {
  const home = join(await scratch(t), "home");
  await mkdir(home);
  const path = join(home, "journal.db");
  const newer = `const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)});
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); PRAGMA user_version=2; INSERT INTO t VALUES (1)");
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["--no-warnings", "-e", newer]);
  const files = async () => (await readdir(home)).filter((f) => !f.endsWith("-shm")).toSorted();
  const before = { files: await files(), db: await readFile(path) };
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("unsupported"));
  assert.deepEqual(await files(), before.files);
  assert.ok(before.db.equals(await readFile(path)), "journal.db bytes changed");
});
