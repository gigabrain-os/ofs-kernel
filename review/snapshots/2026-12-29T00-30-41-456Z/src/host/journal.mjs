// SQLite is the only thing that opens journal.db, and the exclusive lock its connection holds on
// that file is what makes a host the single writer of a home. SQLite tracks its locks per process
// and per file, so every other open is refused alike: one in the same module, in a worker thread,
// through a second copy of this package or from another process. A refused open closes only its
// own SQLite connection, which leaves the holder's lock as it was. An existing journal is read
// through a read-only connection first, so a journal of another format is refused before
// anything in its home is created or written.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FINAL, fault } from "../engine/reduce.mjs";

// Raise FORMAT whenever a host would read an existing journal differently, pinned plans included.
const FORMAT = 1;
const SQLITE_BUSY = 5;
const SQLITE_READONLY = 8;
const PAGE = 256;
const TABLES = `
CREATE TABLE tasks (id TEXT PRIMARY KEY, pinned TEXT NOT NULL) STRICT;
CREATE TABLE commands (key TEXT PRIMARY KEY, id TEXT NOT NULL, content TEXT NOT NULL) STRICT;
CREATE TABLE events (pos INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, seq INTEGER NOT NULL,
  type TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (id, seq)) STRICT;
PRAGMA user_version = ${FORMAT};`;
const EVENT = "SELECT id, seq, pos, type, data FROM events";

/** The one journal of a home. Holding it open is what makes this host the single writer. */
export class Journal {
  #db;

  /** @param {string} home */
  constructor(home) {
    const path = join(home, "journal.db");
    if (existsSync(path)) refuseOtherFormat(path);
    else createHome(home);
    try {
      this.#db = new DatabaseSync(path);
    } catch (error) {
      throw asFault(error, path);
    }
    try {
      // An exclusive lock taken here stays with the connection until it closes or the process dies.
      this.#db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
      const { format, tables } = shapeOf(this.#db);
      if (format === 0 && tables === 0) this.#db.exec(TABLES);
      else if (format !== FORMAT) throw unsupported(path, `format ${format}`);
      this.#db.exec("COMMIT");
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
    this.#db.close();
  }
}

// Refuse an existing journal this host does not read, through a connection that cannot write.
/** @param {string} path */
function refuseOtherFormat(path) {
  /** @type {DatabaseSync | undefined} */
  let probe;
  try {
    probe = new DatabaseSync(path, { readOnly: true });
    const mode = probe.prepare("PRAGMA journal_mode").get()?.journal_mode;
    if (mode === "wal") throw unsupported(path, "a write-ahead journal");
    const { format, tables } = shapeOf(probe);
    const fresh = format === 0 && tables === 0;
    if (format !== FORMAT && !fresh) throw unsupported(path, `format ${format}`);
  } catch (error) {
    // A journal whose last transaction was cut off reads only after its rollback, which needs a
    // writer: that one case goes on to the locked open, where the format is checked again.
    if (codeOf(error) !== SQLITE_READONLY) throw asFault(error, path);
  } finally {
    probe?.close();
  }
}

/** @param {string} home */
function createHome(home) {
  try {
    mkdirSync(home, { recursive: true });
  } catch (error) {
    const next = "Give the host a home directory it can create and write.";
    throw fault("invalid", `home ${home} cannot be taken (${String(error)})`, next, home);
  }
}

/** @param {DatabaseSync} db @returns {{ format: number, tables: number }} */
function shapeOf(db) {
  const format = db.prepare("PRAGMA user_version").get()?.user_version;
  const tables = db.prepare("SELECT count(*) AS n FROM sqlite_schema").get()?.n;
  return { format: Number(format), tables: Number(tables) };
}

// The primary SQLite result code of an error; extended codes keep it in their low byte.
/** @param {unknown} error @returns {number | null} */
function codeOf(error) {
  const code = error instanceof Error && "errcode" in error ? error.errcode : null;
  return typeof code === "number" ? code % 256 : null;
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
  if (codeOf(error) === SQLITE_BUSY) return held(path);
  return unsupported(path, `no journal this host can read (${error.message})`);
}
