// Preloaded into every test process through NODE_OPTIONS: the host asks SQLite for the full flush,
// and on this one statement the tests do not get it. A commit that waits for the storage costs
// about 14 ms on macOS, which the suite would pay a few thousand times to learn nothing: no test
// cuts the power. Everything else the host says to SQLite passes as it is.
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

/** What SQLite itself runs. The flush test uses it to open a journal exactly as the host asks. */
/** @type {(this: DatabaseSync, sql: string) => void} */
export const exec = Reflect.get(DatabaseSync.prototype, "exec");

/** @this {DatabaseSync} @param {string} sql */
DatabaseSync.prototype.exec = function unflushed(sql) {
  exec.call(this, sql.replace("PRAGMA fullfsync = ON", "PRAGMA fullfsync = OFF"));
};

// Child processes load it too, by its full path wherever they start, beside the options given.
const given = process.env.NODE_OPTIONS ?? "";
const others = given.replace(/\s*--import[= ](?:"[^"]*|\S*)no-full-flush\.mjs"?/g, "").trim();
process.env.NODE_OPTIONS = `${others} --import "${import.meta.filename}"`.trim();
