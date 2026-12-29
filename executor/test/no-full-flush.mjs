// Preloaded into every test process through NODE_OPTIONS: the host asks SQLite for the full flush,
// and on this one statement the tests do not get it. A commit that waits for the storage costs
// about 14 ms on macOS, which the suite would pay a few thousand times to learn nothing: no test
// cuts the power. Everything else the host says to SQLite passes as it is.
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

/** What SQLite itself runs. The flush test uses it to open a journal exactly as the host asks. */
export const exec = DatabaseSync.prototype.exec;

/** @this {DatabaseSync} @param {string} sql */
DatabaseSync.prototype.exec = function unflushed(sql) {
  exec.call(this, sql.replace("PRAGMA fullfsync = ON", "PRAGMA fullfsync = OFF"));
};

// By its full path, so a test process started in another directory loads it too.
process.env.NODE_OPTIONS = `--import "${import.meta.filename}"`;
