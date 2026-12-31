// The journal is format 7, and a home of format 5 or 6 is raised when it is opened (API.md,
// DECISIONS.md 23 and 27): what becomes of its tasks, and what a host leaves that dies on the way.
// One of format 5 that names a check in any plan is refused (DECISIONS.md 24).
// The other formats that are refused: host.test.mjs, host-faults.test.mjs.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, until, wiring } from "./support.mjs";

/** @typedef {Record<"compilations" | "tasks" | "commands" | "events", (string | number)[][]>} Rows */

/** @param {string} name @returns {{ format: number, schema: string[] } & Rows} */
const written = (name) => JSON.parse(readFileSync(join(import.meta.dirname, name), "utf8"));

// A home as the host of commit aea7f83 wrote it, before a leaf could have a folder of its own:
// a task without repositories that completed, one at its gate and one whose first turn was open.
// The IDs and the path of the factory were renamed.
const { format: FORMAT_5, schema, ...TABLES } = written("journal-before-folders.json");
// One by the same host, in which a task ended whose leaf had a check, and one without waits.
const { format: _format, schema: _schema, ...CHECKED } = written("journal-with-check.json");
// One by the host of commit 065f3a5, before a stage could wait: a task that completed with a note
// on its answer, one at its gate and one whose first turn was open. IDs and path were renamed, and
// the hash of each command is the one that host gives to the renamed content.
const { format: FORMAT_6, schema: _schema6, ...WAITLESS } = written("journal-before-waits.json");
const CHILD = join(import.meta.dirname, "raise-child.mjs");
// Windows ends a killed process at once too, with the exit code 1 and no signal.
const KILLED = process.platform === "win32" ? 1 : "SIGKILL";

/** @template T @param {string} home @param {(db: DatabaseSync) => T} work @returns {T} */
function journal(home, work) {
  const db = new DatabaseSync(join(home, "journal.db"));
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** @param {number} [format] @param {Rows} [rows] */
async function oldHome(format = FORMAT_5, rows = TABLES) {
  const root = await scratch();
  const home = join(root, "home");
  await mkdir(home);
  journal(home, (db) => {
    db.exec(`BEGIN; ${schema.join("; ")}; PRAGMA user_version = ${format}`);
    for (const [table, list] of Object.entries(rows)) {
      for (const row of list) {
        db.prepare(`INSERT INTO ${table} VALUES (${row.map(() => "?").join(", ")})`).run(...row);
      }
    }
    db.exec("COMMIT");
  });
  return { root, home };
}

/** @param {string} home The format of a closed home and every row it holds. */
function contentsOf(home) {
  return journal(home, (db) => {
    const tables = Object.keys(TABLES).map((table) => {
      const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
      return [table, rows.map((row) => Object.values(row))];
    });
    const format = db.prepare("PRAGMA user_version").get()?.user_version;
    return { format, tables: Object.fromEntries(tables) };
  });
}

// Functions whose workspace function also serves a task without repositories.
function serving() {
  const wired = wiring();
  Object.assign(wired.workspace ?? {}, { bare: true });
  return wired;
}

/** @param {Api} api @param {object} human @param {string} id @param {string} text */
async function reply(api, human, id, text) {
  const { gate, seq } = await api.read(id);
  await api.send({ kind: "answer", key: `${id}-${text}`, id, gate: gate?.id, text }, human);
  return until(api, id, seq);
}

/** @type {[number, Rows][]} */
const HOMES = [
  [FORMAT_5, TABLES],
  [FORMAT_6, WAITLESS],
];
for (const [format, rows] of HOMES) {
  await test(`a home of format ${format} becomes format 7 when it is opened, and nothing else in it changes`, async () => {
    const { home } = await oldHome(format, rows);
    assert.deepEqual(contentsOf(home), { format, tables: rows });
    // A second open finds format 7 and leaves it.
    for (const _ of [1, 2]) {
      await (await open({ ...serving(), home, human: {} })).close();
      assert.deepEqual(contentsOf(home), { format: 7, tables: rows });
    }
  });
}

await test("the tasks of a home of format 6 go on as they were, and a key used there keeps its content", async (t) => {
  const { home } = await oldHome(FORMAT_6, WAITLESS);
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  /** @type {TaskEvent[]} */
  const events = [];
  for await (const event of api.watch("ended")) if ("seq" in event) events.push(event);
  assert.deepEqual(
    events.map(({ pos, id, seq, type, data }) => [pos, id, seq, type, JSON.stringify(data)]),
    WAITLESS.events.filter(([, id]) => id === "ended"),
  );
  const waiting = await api.read("waiting");
  const opened = WAITLESS.events.find(
    ([, id, , type]) => id === "waiting" && type === "gate.opened",
  );
  const { at } = JSON.parse(String(opened?.[4]));
  const waits = { for: "review", who: "person", says: "Good?", since: at };
  assert.deepEqual(waiting.waits, waits);
  // A start says nothing of unattended, so its content is what the older host kept the hash of.
  const again = start("/factories/gated", "waiting");
  assert.deepEqual(await api.send(again), waiting);
  await assert.rejects(api.send({ ...again, unattended: true }), refusal("conflict"));

  await until(api, "pending");
  assert.deepEqual([wired.calls.length, wired.calls[0]?.effect], [1, "pending.1"]);
  for (const id of ["pending", "waiting"]) {
    await reply(api, human, id, "go");
    assert.equal((await api.read(id)).status, "completed");
  }
});

for (const format of [4, 8]) {
  await test(`a home of format ${format} is refused and stays as it was to the byte`, async () => {
    const { home } = await oldHome(format);
    const before = await readFile(join(home, "journal.db"));
    await assert.rejects(open({ ...serving(), home, human: {} }), (error) => {
      assert.match(String(error), new RegExp(`journal\\.db holds format ${format}`));
      return refusal("unsupported")(error);
    });
    assert.deepEqual(await readdir(home), ["journal.db"]);
    assert.ok(before.equals(await readFile(join(home, "journal.db"))));
  });
}

await test("a home of format 5 with a check in the plan of an ended task alone is refused and stays as it was to the byte", async () => {
  const plans = CHECKED.compilations.map(([, text]) => JSON.parse(String(text)).plan.stages.make);
  assert.deepEqual(
    plans.map((stage) => stage.check),
    ["sound", null],
  );
  const { home } = await oldHome(FORMAT_5, CHECKED);
  const before = await readFile(join(home, "journal.db"));
  const wired = serving();
  for (const _ of [1, 2]) {
    await assert.rejects(open({ ...wired, home, human: {} }), (error) => {
      assert.match(String(error), /journal\.db .*\bcheck\b/);
      return refusal("unsupported")(error);
    });
  }
  assert.deepEqual(await readdir(home), ["journal.db"]);
  assert.ok(before.equals(await readFile(join(home, "journal.db"))));
  assert.deepEqual(wired.calls, []);
});

// The rows of a home of format 5 whose one compilation was changed, under the hash it then has.
/** @param {(compiled: Compiled) => void} change @returns {Rows} */
function changed(change) {
  const [[hash, text] = []] = TABLES.compilations;
  const compiled = JSON.parse(String(text));
  change(compiled);
  const other = JSON.stringify(compiled);
  const now = createHash("sha256").update(other).digest("hex");
  const rows = JSON.parse(JSON.stringify(TABLES).replaceAll(String(hash), now));
  return { ...rows, compilations: [[now, other]] };
}

await test("a home of format 5 whose plans only speak of a check is raised", async (t) => {
  // The prompt of the leaf reads as a check would, and so does the name of a worker's setting.
  const rows = changed(({ plan, workers }) => {
    Object.assign(plan.stages.draft ?? {}, { prompt: 'Write "check":"sound".' });
    Object.assign(workers.lead?.settings ?? {}, { mcpServers: { check: { check: "sound" } } });
  });
  const { home } = await oldHome(FORMAT_5, rows);
  const api = await open({ ...serving(), home, human: {} });
  t.after(() => api.close());
  assert.equal((await api.read("waiting")).status, "waiting");
});

await test("a plan of format 5 nested deeper than SQLite reads is refused for its check, and raised without", async () => {
  for (const check of ["sound", null]) {
    const rows = changed(({ plan, workers }) => {
      Object.assign(plan.stages.draft ?? {}, { check });
      const deep = JSON.parse(`${'{"a":'.repeat(2000)}1${"}".repeat(2000)}`);
      Object.assign(workers.lead?.settings ?? {}, { mcpServers: { deep } });
    });
    const { home } = await oldHome(FORMAT_5, rows);
    const opened = open({ ...serving(), home, human: {} });
    if (check === null) await (await opened).close();
    else await assert.rejects(opened, refusal("unsupported"));
    assert.equal(contentsOf(home).format, check === null ? 7 : 5);
  }
});

await test("a plan of format 5 that nobody can read names no check: its own task is refused, and the home goes on", async (t) => {
  const [[hash] = [], readable = []] = CHECKED.compilations;
  const { home } = await oldHome(FORMAT_5, {
    ...CHECKED,
    compilations: [[String(hash), "{"], readable],
  });
  const api = await open({ ...serving(), home, human: {} });
  t.after(() => api.close());
  assert.equal((await api.read("waiting")).status, "waiting");
  await assert.rejects(api.read("ended"), refusal("unsupported"));
});

await test("the tasks of a home of format 5 go on without a directory, and one that continues them gets one", async (t) => {
  const { root, home } = await oldHome();
  const wired = serving();
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  /** @type {TaskEvent[]} */
  const ended = [];
  for await (const event of api.watch("ended")) if ("seq" in event) ended.push(event);
  const kept = TABLES.events.filter(([, id]) => id === "ended");
  assert.deepEqual(
    ended.map(({ pos, id, seq, type, data }) => [pos, id, seq, type, JSON.stringify(data)]),
    kept,
  );
  assert.equal((await api.read("ended")).output, "draft 1");

  // The turn that was open is made again, with its effect ID and without a directory.
  await until(api, "pending");
  const [again] = wired.calls;
  assert.deepEqual(
    [again?.effect, again?.dir, "folder" in (again ?? {})],
    ["pending.1", null, false],
  );
  await reply(api, human, "pending", "go");
  await reply(api, human, "waiting", "redo");
  await reply(api, human, "waiting", "go");
  for (const id of ["pending", "waiting"]) {
    const snapshot = await api.read(id);
    assert.deepEqual([snapshot.status, "dir" in snapshot], ["completed", false]);
  }
  assert.ok(wired.calls.every((call) => call.dir === null));

  const dir = await factory(root, FACTORIES.gated);
  const next = await api.send({ ...start(dir, "next"), from: "waiting" });
  await until(api, next.id);
  const space = wired.calls.find((call) => "repositories" in call);
  assert.deepEqual([space?.task, space?.from], [next.id, { task: "waiting", dir: null }]);
  assert.ok((await api.read(next.id)).dir);
});

/** @param {string} home @param {string} statement @param {string} mark @returns {Promise<string | number | null>} */
function dieAt(home, statement, mark) {
  const child = spawn(process.execPath, ["--no-warnings", CHILD, home, statement, mark], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  return new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal ?? code)));
}

/** @type {[string, string, number][]} */
const DEATHS = [
  ["before it raises the format", "PRAGMA user_version = 7", 5],
  ["before the commit", "COMMIT", 7],
];
for (const [when, statement, format] of DEATHS) {
  await test(`a host that dies with the lock taken, ${when}, leaves format 5, and the next open raises it`, async () => {
    const { root, home } = await oldHome();
    const mark = join(root, "mark");
    assert.equal(await dieAt(home, statement, mark), KILLED);
    const seen = JSON.parse(await readFile(mark, "utf8"));
    assert.deepEqual(seen, { format, within: true }, "it died in the transaction");
    assert.deepEqual(contentsOf(home), { format: 5, tables: TABLES });
    await (await open({ ...serving(), home, human: {} })).close();
    assert.deepEqual(contentsOf(home), { format: 7, tables: TABLES });
  });
}
