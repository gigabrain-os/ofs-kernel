// Opens a home and dies while the transaction that takes its lock is open: when the host is about
// to run the statement that begins with the text it is given. It leaves a mark with the format
// the home had in that transaction.
import { writeFileSync } from "node:fs";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { open } from "../src/host/index.mjs";
import { wiring } from "./support.mjs";

const [home = "", statement = "", mark = ""] = process.argv.slice(2);
/** @type {(this: DatabaseSync, sql: string) => void} */
const exec = Reflect.get(DatabaseSync.prototype, "exec");

/** @this {DatabaseSync} @param {string} sql */
DatabaseSync.prototype.exec = function dying(sql) {
  if (sql.startsWith(statement)) {
    const format = this.prepare("PRAGMA user_version").get()?.user_version;
    writeFileSync(mark, JSON.stringify({ format, within: this.isTransaction }));
    process.kill(process.pid, "SIGKILL");
  }
  exec.call(this, sql);
};

await open({ ...wiring(), home, human: {} });
