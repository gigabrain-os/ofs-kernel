// SQLite is the only thing that opens journal.db, and the exclusive lock its connection holds on
// that file is what makes a host the single writer of a home. SQLite tracks its locks per process
// and per file, so every other open is refused alike: one in the same module, in a worker thread,
// through a second copy of this package or from another process. A refused open closes only its
// own SQLite connection, which leaves the holder's lock as it was.
//
// Every open takes that lock first and reads the format under it. When the last writer died,
// SQLite recovers the journal on the way, to the last state that writer committed. A journal of
// another format is then refused before this host creates a table, a row or a file of its own.
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FINAL, fault } from "../engine/reduce.mjs";

// Raise FORMAT whenever a host would read an existing journal differently, pinned plans included.
const FORMAT = 7;
// A home of one of these holds no leaf that waits and no question; it means what it meant, unless
// a plan in it names a check, which this host does not run.
const RAISED = [5, 6];
const SQLITE_BUSY = 5;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
const PAGE = 256;
const TABLES = `
CREATE TABLE compilations (hash TEXT PRIMARY KEY, text TEXT NOT NULL) STRICT;
CREATE TABLE tasks (id TEXT PRIMARY KEY, plan TEXT NOT NULL, versions TEXT NOT NULL) STRICT;
CREATE TABLE commands (key TEXT PRIMARY KEY, id TEXT NOT NULL, hash TEXT NOT NULL) STRICT;
CREATE TABLE events (pos INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, seq INTEGER NOT NULL,
  type TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (id, seq)) STRICT;
PRAGMA user_version = ${FORMAT};`;
const FLUSH = "PRAGMA synchronous = FULL; PRAGMA fullfsync = ON";
const EVENT = "SELECT id, seq, pos, type, data FROM events";

/** The one journal of a home. Holding it open is what makes this host the single writer. */
export class Journal {
  #db;

  /** @param {string} home */
  constructor(home) {
    const path = join(home, "journal.db");
    requireWritable(home, path);
    try {
      this.#db = new DatabaseSync(path);
    } catch (error) {
      throw asFault(error, path);
    }
    try {
      // A commit is flushed to the storage where the system can. An exclusive lock taken here stays
      // with the connection until it closes or the process dies.
      this.#db.exec(`${FLUSH}; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE`);
      const format = Number(this.#db.prepare("PRAGMA user_version").get()?.user_version);
      const tables = this.#db.prepare("SELECT count(*) AS n FROM sqlite_schema").get()?.n;
      if (format === 0 && tables === 0) this.#db.exec(TABLES);
      else if (RAISED.includes(format)) {
        const plans = this.#db.prepare("SELECT text FROM compilations").all();
        if (plans.some(namesCheck))
          throw unsupported(path, `format ${format} and a plan that names a check`);
        this.#db.exec(`PRAGMA user_version = ${FORMAT}`);
      } else if (format !== FORMAT) throw unsupported(path, `format ${format}`);
      // The journal is kept in rollback mode, also when another tool switched the file over.
      this.#db.exec("COMMIT; PRAGMA journal_mode = DELETE");
    } catch (error) {
      this.#db.close();
      throw asFault(error, path);
    }
  }

  // Append the records of one input, with its command and task row, in one transaction.
  /** @param {Entry} entry @returns {TaskEvent[]} */
  append({ id, seq, records, command, pinned }) {
    const insert = this.#db.prepare("INSERT INTO events (id, seq, type, data) VALUES (?, ?, ?, ?)");
    this.#db.exec("BEGIN");
    try {
      if (pinned !== undefined) {
        // A compilation is stored once, under its hash, and never changed.
        const { hash, text, versions } = pinned;
        const kept = this.#db.prepare("SELECT text FROM compilations WHERE hash = ?").get(hash);
        if (kept !== undefined && kept.text !== text) throw damaged(`stored as ${hash}`);
        this.#db.prepare("INSERT OR IGNORE INTO compilations VALUES (?, ?)").run(hash, text);
        const task = this.#db.prepare("INSERT INTO tasks (id, plan, versions) VALUES (?, ?, ?)");
        task.run(id, hash, JSON.stringify(versions));
      }
      if (command !== undefined) {
        const row = this.#db.prepare("INSERT INTO commands (key, id, hash) VALUES (?, ?, ?)");
        row.run(command.key, id, command.hash);
      }
      const events = records.map(({ type, data }, index) => {
        const next = seq + index + 1;
        const pos = Number(insert.run(id, next, type, JSON.stringify(data)).lastInsertRowid);
        return { id, seq: next, pos, type, data };
      });
      this.#db.exec("COMMIT");
      return events;
    } catch (error) {
      // SQLite has already rolled back after some failures, a full disk among them.
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  // What a task is pinned to. The compilation its hash names must be there and hash to it.
  /** @param {string} id @returns {Pinned | null} */
  pinned(id) {
    const from = "tasks LEFT JOIN compilations ON hash = plan WHERE id = ?";
    const row = this.#db.prepare(`SELECT plan, versions, text FROM ${from}`).get(id);
    if (row === undefined) return null;
    const { plan: hash, text, versions } = row;
    if (text === null || hashOf(String(text)) !== hash) throw damaged(`of task ${id}`);
    return { ...JSON.parse(String(text)), hash, versions: JSON.parse(String(versions)) };
  }

  // Which task a key was used for, and the hash of the content it came with.
  /** @param {string} key @returns {{ id: string, hash: string } | null} */
  command(key) {
    const row = this.#db.prepare("SELECT id, hash FROM commands WHERE key = ?").get(key);
    return row === undefined ? null : { id: String(row.id), hash: String(row.hash) };
  }

  // A task has ended exactly when its last event that is not a remark is a terminal one.
  /** @returns {string[]} */
  unfinished() {
    const final = FINAL.map((type) => `'${type}'`).join(", ");
    const last = `coalesce((SELECT type FROM events WHERE id = tasks.id AND type <> 'annotated' ORDER BY seq DESC LIMIT 1), '')`;
    const rows = this.#db.prepare(`SELECT id FROM tasks WHERE ${last} NOT IN (${final})`).all();
    return rows.map((row) => String(row.id));
  }

  // One page of the events of a task after `seq`, or of the whole home after `pos` when id is null.
  /** @param {string | null} id @param {number} after @returns {TaskEvent[]} */
  page(id, after) {
    const rows =
      id === null
        ? this.#db.prepare(`${EVENT} WHERE pos > ? ORDER BY pos LIMIT ${PAGE}`).all(after)
        : this.#db
            .prepare(`${EVENT} WHERE id = ? AND seq > ? ORDER BY seq LIMIT ${PAGE}`)
            .all(id, after);
    return rows.map((row) => ({
      id: String(row.id),
      seq: Number(row.seq),
      pos: Number(row.pos),
      type: String(row.type),
      data: JSON.parse(String(row.data)),
    }));
  }

  // The seq of the last event of a task, or the pos of the last event of the home when id is null.
  /** @param {string | null} id @returns {number} */
  last(id) {
    const row =
      id === null
        ? this.#db.prepare("SELECT max(pos) AS last FROM events").get()
        : this.#db.prepare("SELECT max(seq) AS last FROM events WHERE id = ?").get(id);
    return Number(row?.last ?? 0);
  }

  close() {
    this.#db.close();
  }
}

/** @param {string} text @returns {string} The SHA-256 of the text, in lowercase hex. */
export function hashOf(text) {
  return createHash("sha256").update(text).digest("hex");
}

/** @param {Record<string, unknown>} row @returns {boolean} A plan nobody can read names none. */
function namesCheck({ text }) {
  try {
    return Object.values(JSON.parse(String(text)).plan.stages).some(({ check }) => check);
  } catch {
    return false;
  }
}

/** @param {string} which @returns {Fault} */
function damaged(which) {
  const next = "Restore the journal from a copy; a compilation in it is missing or changed.";
  return fault("unsupported", `the compilation ${which} does not match its hash`, next);
}

// Create a home that is new, and refuse one the process may not write, before SQLite opens it:
// SQLite would open such a journal for reading and fail at the first commit.
/** @param {string} home @param {string} path */
function requireWritable(home, path) {
  try {
    mkdirSync(home, { recursive: true });
    accessSync(home, constants.W_OK);
    if (existsSync(path)) accessSync(path, constants.W_OK);
  } catch (error) {
    throw untakeable(home, error);
  }
}

/** @param {string} path @param {unknown} cause @returns {Fault} */
function untakeable(path, cause) {
  const next = "Give the host a home directory it can create and write.";
  return fault("invalid", `home ${path} cannot be taken (${String(cause)})`, next, path);
}

/** @param {string} path @param {string} found @returns {Fault} */
function unsupported(path, found) {
  const next = `Open this home with a host that reads that format; this one reads ${RAISED.join(", ")} and ${FORMAT}.`;
  return fault("unsupported", `${path} holds ${found}`, next, path);
}

// What a failure to open or read the journal means: held, another kind of file, or out of reach.
/** @param {unknown} error @param {string} path @returns {unknown} */
function asFault(error, path) {
  if (!(error instanceof Error) || "next" in error) return error;
  // The primary SQLite result code; extended codes keep it in their low byte.
  const code = "errcode" in error && typeof error.errcode === "number" ? error.errcode % 256 : null;
  if (code === SQLITE_BUSY) {
    const next = "Close the other host of this home first; a home has one writer.";
    return fault("conflict", `${path} is held by another writer`, next, path);
  }
  if (code === SQLITE_NOTADB || code === SQLITE_CORRUPT) {
    return unsupported(path, `no journal this host can read (${error.message})`);
  }
  return untakeable(path, error);
}
