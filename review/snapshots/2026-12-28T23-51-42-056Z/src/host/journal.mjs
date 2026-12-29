import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FINAL, fault } from "../engine/reduce.mjs";

// Raise FORMAT whenever a host would read an existing journal differently, pinned plans included.
const FORMAT = 1;
const SQLITE_BUSY = 5;
const PAGE = 256;
// The homes this process holds, by device and inode. Closing any descriptor of journal.db drops
// the process's lock on it, so a home already held is refused before one of its files is opened.
/** @type {Set<string>} */
const HELD = new Set();
// The SQLite file header: magic text, then the journal kind at byte 18 and user_version at byte 60.
const MAGIC = Buffer.from("SQLite format 3\0");
const HEADER_BYTES = 100;
const WRITE_VERSION_OFFSET = 18;
const ROLLBACK_JOURNAL = 1;
const USER_VERSION_OFFSET = 60;
const TABLES = `
CREATE TABLE tasks (id TEXT PRIMARY KEY, pinned TEXT NOT NULL) STRICT;
CREATE TABLE commands (key TEXT PRIMARY KEY, id TEXT NOT NULL, content TEXT NOT NULL) STRICT;
CREATE TABLE events (pos INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, seq INTEGER NOT NULL,
  type TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (id, seq)) STRICT;
PRAGMA user_version = ${FORMAT};`;
const EVENT = "SELECT id, seq, pos, type, data FROM events";

/** The one journal of a home. Holding it open is what makes this process the single writer. */
export class Journal {
  #db;
  #home;

  /** @param {string} home */
  constructor(home) {
    mkdirSync(home, { recursive: true });
    const path = join(home, "journal.db");
    const { dev, ino } = statSync(home);
    this.#home = `${dev}:${ino}`;
    if (HELD.has(this.#home)) throw held(path);
    refuseOtherFormat(path);
    this.#db = new DatabaseSync(path);
    try {
      // An exclusive lock taken here stays with the connection until it closes or the process dies.
      this.#db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
      const format = this.#db.prepare("PRAGMA user_version").get()?.user_version;
      const tables = this.#db.prepare("SELECT count(*) AS n FROM sqlite_schema").get()?.n;
      if (format === 0 && tables === 0) this.#db.exec(TABLES);
      else if (format !== FORMAT) throw unsupported(path, `format ${String(format)}`);
      this.#db.exec("COMMIT");
      HELD.add(this.#home);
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
        this.#db
          .prepare("INSERT INTO tasks (id, pinned) VALUES (?, ?)")
          .run(id, JSON.stringify(pinned));
      }
      if (command !== undefined) {
        const row = this.#db.prepare("INSERT INTO commands (key, id, content) VALUES (?, ?, ?)");
        row.run(command.key, id, command.content);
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

  /** @param {string} id @returns {Pinned | null} */
  pinned(id) {
    const row = this.#db.prepare("SELECT pinned FROM tasks WHERE id = ?").get(id);
    return row === undefined ? null : JSON.parse(String(row.pinned));
  }

  /** @param {string} key @returns {{ id: string, content: string } | null} */
  command(key) {
    const row = this.#db.prepare("SELECT id, content FROM commands WHERE key = ?").get(key);
    return row === undefined ? null : { id: String(row.id), content: String(row.content) };
  }

  /** @returns {string[]} */
  unfinished() {
    const final = FINAL.map((type) => `'${type}'`).join(", ");
    const done = `SELECT id FROM events WHERE type IN (${final})`;
    const rows = this.#db.prepare(`SELECT id FROM tasks WHERE id NOT IN (${done})`).all();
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
    HELD.delete(this.#home);
    this.#db.close();
  }
}

// Read the header of an existing journal file as plain bytes, so a journal of another format is
// refused before SQLite opens it: opening may replay or checkpoint that journal's own log.
/** @param {string} path */
function refuseOtherFormat(path) {
  if (existsSync(`${path}-wal`))
    throw unsupported(path, "a write-ahead log, which format 1 never has");
  if (!existsSync(path)) return;
  const header = Buffer.alloc(HEADER_BYTES);
  const file = openSync(path, "r");
  try {
    if (readSync(file, header, 0, HEADER_BYTES, 0) === 0) return;
  } finally {
    closeSync(file);
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw unsupported(path, "no SQLite journal");
  const format = header.readUInt32BE(USER_VERSION_OFFSET);
  const rollback = header[WRITE_VERSION_OFFSET] === ROLLBACK_JOURNAL;
  // Format 0 is a file whose first transaction never finished; SQLite decides that one below.
  if (!rollback || (format !== 0 && format !== FORMAT)) {
    throw unsupported(path, rollback ? `format ${format}` : "a write-ahead journal");
  }
}

/** @param {string} path @param {string} found @returns {Fault} */
function unsupported(path, found) {
  const next = `Open this home with a host that reads that format; this one reads format ${FORMAT}.`;
  return fault("unsupported", `${path} holds ${found}`, next, path);
}

/** @param {string} path @returns {Fault} */
function held(path) {
  const next = "Close the other host of this home first; a home has one writer.";
  return fault("conflict", `${path} is held by another writer`, next, path);
}

/** @param {unknown} error @param {string} path @returns {unknown} */
function asFault(error, path) {
  if (!(error instanceof Error) || "next" in error) return error;
  if ("errcode" in error && error.errcode === SQLITE_BUSY) return held(path);
  return unsupported(path, `no journal this host can read (${error.message})`);
}
