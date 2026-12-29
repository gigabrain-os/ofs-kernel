import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, until, waitFor, wiring } from "./support.mjs";

// A waiting task in a home that is then opened under another turn version, which holds the task.
/** @param {import("node:test").TestContext} t @param {string} yaml */
async function heldAtGate(t, yaml) {
  const root = await scratch(t);
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, yaml)));
  await until(first, id);
  const { gate } = await first.read(id);
  await first.close();
  const changed = wiring();
  Object.assign(changed.turn, { version: "2" });
  const human = {};
  const api = await open({ ...changed, home, human });
  t.after(() => api.close());
  return { api, human, id, gate: gate?.id };
}

/** @type {TurnScript} */
function shortWork(x) {
  if (x.kind !== "work") return undefined;
  return new Promise((resolve) => setTimeout(resolve, 20, { text: "ok" }));
}

/** @param {Api} api @param {string} id @param {string} text @param {object} human @param {string} [note] */
async function answerOpenGate(api, id, text, human, note) {
  const { gate } = await api.read(id);
  const command = { kind: "answer", key: `${text}-${gate?.id}`, id, gate: gate?.id, text };
  return api.send(note === undefined ? command : { ...command, note }, human);
}

await test("a function that writes into its input changes neither the task nor a repeated call", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  /** @type {unknown[]} */
  const rework = [];
  /** @type {TurnScript} */
  const script = (x) => {
    if (x.kind === "judge") {
      const { review } = x.answers;
      const { draft } = x.results;
      assert.ok(review && draft, "the judge sees the answer and the draft");
      const yes = x.prompt.endsWith(`${review.text}.`);
      if (yes) review.note = "rewritten by the adapter";
      draft.text = "rewritten too";
      return { yes };
    }
    if (x.visit === 1) return { text: "first" };
    rework.push(structuredClone({ effect: x.effect, answers: x.answers, results: x.results }));
    return new Promise(() => {});
  };
  const human = {};
  const first = await open({ ...wiring(script), home, human });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  await answerOpenGate(first, id, "redo", human, "tighter");
  await waitFor(() => rework.length === 1);
  await first.close();
  const next = await open({ ...wiring(script), home, human: {} });
  t.after(() => next.close());
  await waitFor(() => rework.length === 2);
  const said = { review: { text: "redo", note: "tighter" } };
  assert.deepEqual(rework[0], rework[1], "same effect ID, same input");
  assert.deepEqual(/** @type {JsonObject} */ (rework[0]).answers, said);
});

await test("a client that edits a snapshot changes nothing: only a declared word satisfies the gate", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const human = {};
  const api = await open({ ...wiring(), home, human });
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const snapshot = await api.read(id);
  assert.ok(snapshot.gate);
  snapshot.gate.outputs = "ship";
  const ship = { kind: "answer", key: "a", id, gate: snapshot.gate.id, text: "ship" };
  await assert.rejects(api.send(ship, human), refusal("answer"));
  assert.equal((await api.read(id)).gate?.outputs, "go | redo");
  await api.close();
  const again = await open({ ...wiring(), home, human: {} });
  assert.equal((await again.read(id)).status, "waiting", "the home opens again");
  await again.close();
});

await test("a finished task carries no unbound error under another binding", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const human = {};
  const first = await open({ ...wiring(), home, human });
  const done = await first.send(start(dir, "done"));
  const events = await until(first, done.id);
  await answerOpenGate(first, done.id, "go", human);
  await until(first, done.id, events.length);
  const stopped = await first.send(start(dir, "stopped"));
  await first.send({ kind: "cancel", key: "c", id: stopped.id }, human);
  const waiting = await first.send(start(dir, "waiting"));
  await until(first, waiting.id);
  await first.close();
  const changed = wiring();
  Object.assign(changed.turn, { version: "2" });
  const next = await open({ ...changed, home, human: {} });
  t.after(() => next.close());
  const seen = await Promise.all([done.id, stopped.id, waiting.id].map((id) => next.read(id)));
  assert.deepEqual(
    seen.map((snapshot) => [snapshot.status, snapshot.error?.code]),
    [
      ["completed", undefined],
      ["cancelled", undefined],
      ["waiting", "unbound"],
    ],
  );
});

await test("a write-ahead journal of another format is refused with its files unchanged", async (t) => {
  const home = join(await scratch(t), "home");
  await mkdir(home);
  const path = join(home, "journal.db");
  const newer = `const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)});
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); PRAGMA user_version=2; INSERT INTO t VALUES (1)");
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["--no-warnings", "-e", newer]);
  const files = async () =>
    (await readdir(home)).filter((name) => !name.endsWith("-shm")).toSorted();
  const before = {
    files: await files(),
    db: await readFile(path),
    wal: await readFile(`${path}-wal`),
  };
  assert.deepEqual(before.files, ["journal.db", "journal.db-wal"]);
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("unsupported"));
  assert.deepEqual(await files(), before.files);
  assert.ok(before.db.equals(await readFile(path)), "journal.db bytes are unchanged");
  assert.ok(before.wal.equals(await readFile(`${path}-wal`)), "the log bytes are unchanged");
});

await test("a rollback journal of another format is refused with its home unchanged", async (t) => {
  const home = join(await scratch(t), "home");
  await mkdir(home);
  const path = join(home, "journal.db");
  const other = new DatabaseSync(path);
  other.exec("CREATE TABLE t(x); PRAGMA user_version = 2; INSERT INTO t VALUES (1)");
  other.close();
  const before = await readFile(path);
  await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
    assert.match(String(error), /journal\.db holds format 2/);
    return refusal("unsupported")(error);
  });
  assert.deepEqual(await readdir(home), ["journal.db"]);
  assert.ok(before.equals(await readFile(path)), "journal.db bytes are unchanged");
});

await test("a journal cut off in the middle of a transaction opens at its last commit", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const human = {};
  const first = await open({ ...wiring(), home, human });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  const events = await until(first, id);
  await first.close();
  const path = join(home, "journal.db");
  const cutOff = `const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)});
    db.exec("PRAGMA cache_size = 1; BEGIN EXCLUSIVE");
    db.prepare("INSERT INTO events (id, seq, type, data) VALUES ('cut', 1, 'started', ?)")
      .run("x".repeat(2_000_000));
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["--no-warnings", "-e", cutOff]);
  assert.deepEqual((await readdir(home)).toSorted(), ["journal.db", "journal.db-journal"]);
  const next = await open({ ...wiring(), home, human });
  t.after(() => next.close());
  assert.deepEqual(await until(next, id), events, "the committed events, and only those");
  await answerOpenGate(next, id, "go", human);
  await until(next, id, events.length);
  assert.equal((await next.read(id)).status, "completed");
});

await test("a watcher that lags behind the end of a task still gets its progress, in order", async (t) => {
  const root = await scratch(t);
  /** @type {{ report: Report, finish: () => void } | undefined} */
  let running;
  /** @type {TurnScript} */
  const script = (x) => {
    if (x.kind === "judge") return { yes: x.prompt.startsWith("The work is done") };
    return new Promise((resolve) => {
      running = { report: x.report, finish: () => resolve({ text: "done" }) };
    });
  };
  const api = await open({ ...wiring(script), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.looping)));
  const feed = api.watch(id);
  const seen = [(await feed.next()).value];
  await waitFor(() => running !== undefined);
  running?.report({ note: "half" });
  running?.finish();
  for (let status = ""; status !== "completed"; { status } = await api.read(id)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  for (let item = await feed.next(); !item.done; item = await feed.next()) seen.push(item.value);
  const types = seen.map((item) => item?.type);
  assert.equal(types.filter((type) => type === "progress").length, 1);
  assert.ok(types.indexOf("progress") < types.indexOf("returned"), types.join(" "));
  assert.equal(types.at(-1), "completed");
});

await test("watch closes when the task ends even if its cursor is beyond the last event", async (t) => {
  const root = await scratch(t);
  const human = {};
  const api = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const events = await until(api, id);
  const pending = api.watch(id, 1000).next();
  await answerOpenGate(api, id, "go", human);
  await until(api, id, events.length);
  const result = await Promise.race([
    pending.then((item) => (item.done ? "closed" : "yielded")),
    new Promise((resolve) => setTimeout(resolve, 500, "still open")),
  ]);
  assert.equal(result, "closed");
});

await test("the longest limit a timer can keep leaves a short call alone", async (t) => {
  const root = await scratch(t);
  const limits = { stall: 2 ** 31 - 1, wall: 2 ** 31 - 1 };
  const api = await open({ ...wiring(shortWork), limits, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const snapshot = await api.read(id);
  assert.equal(snapshot.status, "waiting", snapshot.error?.message);
});

await test("a changed workspace version holds a task that has no directory yet", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  /** @param {string} version @param {boolean} answers */
  const wired = (version, answers) => {
    const functions = wiring();
    const workspace = async () => (answers ? { dir: join(root, "space") } : new Promise(() => {}));
    return { ...functions, workspace: Object.assign(workspace, { version }) };
  };
  const first = await open({ ...wired("1", false), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.checked)));
  for await (const event of first.watch(id)) if (event.type === "requested") break;
  await first.close();

  const moved = wired("2", true);
  const held = await open({ ...moved, home, human: {} });
  const snapshot = await held.read(id);
  assert.deepEqual(
    [snapshot.status, snapshot.dir, snapshot.error?.code],
    ["running", undefined, "unbound"],
  );
  assert.match(snapshot.error?.message ?? "", /workspace is pinned at version 1/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(moved.calls.length, 0, "a held task dispatches nothing");
  await held.close();

  const back = await open({ ...wired("1", true), home, human: {} });
  t.after(() => back.close());
  await until(back, id);
  const released = await back.read(id);
  assert.deepEqual(
    [released.status, released.dir, released.error],
    ["waiting", join(root, "space"), undefined],
  );
});

await test("a rejected check fails with check, a rejected workspace with worker", async (t) => {
  const root = await scratch(t);
  const dir = await factory(root, FACTORIES.checked);
  const refuse = Object.assign(async () => Promise.reject(new Error("the tool is gone")), {
    version: "1",
  });
  for (const [name, code] of [
    ["sound", "check"],
    ["workspace", "worker"],
  ]) {
    const functions = wiring();
    const wired =
      name === "sound"
        ? { ...functions, checks: { sound: refuse } }
        : { ...functions, workspace: refuse };
    const api = await open({ ...wired, home: join(root, `home-${name}`), human: {} });
    t.after(() => api.close());
    const { id } = await api.send(start(dir));
    const events = await until(api, id);
    const { status, error } = await api.read(id);
    assert.deepEqual(
      [status, error?.code, error?.message],
      ["failed", code, "the tool is gone"],
      name,
    );
    assert.equal(events.at(-1)?.data.kind, name === "sound" ? "check" : "workspace");
  }
});

await test("a stale gate is a conflict whatever the word is", async (t) => {
  const root = await scratch(t);
  const human = {};
  const api = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const first = await until(api, id);
  const { gate } = await api.read(id);
  await answerOpenGate(api, id, "redo", human);
  await until(api, id, first.length);
  const stale = { kind: "answer", key: "stale", id, gate: gate?.id, text: "no such word" };
  await assert.rejects(api.send(stale, human), refusal("conflict"));
});

await test("a progress report that is not an object throws invalid inside the function", async (t) => {
  const root = await scratch(t);
  /** @type {unknown[]} */
  const thrown = [];
  /** @type {TurnScript} */
  const script = (x) => {
    if (x.kind !== "work") return undefined;
    const reportAnything = /** @type {(data: unknown) => void} */ (x.report);
    for (const data of ["half", 7, null, ["half"]]) {
      try {
        reportAnything(data);
      } catch (error) {
        thrown.push(error);
      }
    }
    x.report({ note: "half" });
    return { text: "done" };
  };
  const api = await open({ ...wiring(script), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const progress = [];
  for await (const item of api.watch(id)) {
    if (item.type === "progress") progress.push(item.data.note);
    if (item.type === "gate.opened") break;
  }
  assert.equal(thrown.length, 4);
  for (const error of thrown) refusal("invalid")(error);
  assert.deepEqual(progress, ["half"], "only the object reached the watcher");
});

await test("a result that cannot be recorded stops the host; the next open repeats the call", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  /** @type {JsonObject[]} */
  const calls = [];
  /** @type {TurnScript} */
  const script = ({ signal: _signal, report: _report, ...input }) => {
    if (input.kind === "work") calls.push(input);
    return undefined;
  };
  const insert = StatementSync.prototype.run;
  let failing = false;
  // The journal's disk gives out exactly when the first result is to be written.
  /** @this {StatementSync} @param {import("node:sqlite").SQLInputValue[]} values */
  function failingRun(...values) {
    if (failing) throw new Error("disk I/O error");
    return Reflect.apply(insert, this, values);
  }
  t.mock.method(StatementSync.prototype, "run", failingRun);
  const api = await open({ ...wiring(script), home, human: {} });
  const { id, seq } = await api.send(start(await factory(root, FACTORIES.gated)));
  failing = true;
  const feed = api.watch(id, seq);
  await assert.rejects(feed.next(), (error) => {
    const said = `the journal did not take the result of effect ${id}.1 for task ${id} (disk I/O error)`;
    assert.equal(String(error), `Error: the host stopped: ${said}`);
    return refusal("uncertain")(error);
  });
  await assert.rejects(api.read(id), refusal("uncertain"));
  await assert.rejects(api.send(start(root, "other")), refusal("uncertain"));
  await assert.rejects(api.watch(null).next(), refusal("uncertain"));
  await api.close();

  failing = false;
  const next = await open({ ...wiring(script), home, human: {} });
  t.after(() => next.close());
  assert.deepEqual(await next.read(id), { id, status: "running", seq, stage: "draft" });
  const events = await until(next, id);
  assert.deepEqual(
    events.map((event) => event.seq),
    events.map((_, index) => index + 1),
  );
  assert.deepEqual(
    events.slice(seq).map((event) => event.type),
    ["returned", "gate.opened"],
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0], "the call was repeated with the same effect ID and input");
});

await test("a command the journal does not take stops the host; the same key succeeds afterwards", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const failed = new Error("database or disk is full");
  const api = await open({ ...wiring(), home, human: {} });
  const stopping = t.mock.method(StatementSync.prototype, "run", () => {
    throw failed;
  });
  await assert.rejects(api.send(start(dir)), (error) => {
    assert.match(
      String(error),
      /^Error: the host stopped: the journal did not take a command for task .+ \(database or disk is full\)$/,
    );
    return refusal("uncertain")(error);
  });
  stopping.mock.restore();
  await assert.rejects(api.read("any"), refusal("uncertain"));
  await api.close();

  const next = await open({ ...wiring(), home, human: {} });
  t.after(() => next.close());
  const { id } = await next.send(start(dir));
  const events = await until(next, id);
  assert.equal(events[0]?.pos, 1, "the refused command left nothing in the journal");
  assert.equal((await next.read(id)).status, "waiting");
});

await test("cancelling a held task returns a cancelled snapshot without an unbound error", async (t) => {
  const { api, human, id } = await heldAtGate(t, FACTORIES.gated);
  assert.equal((await api.read(id)).error?.code, "unbound");
  const cancel = { kind: "cancel", key: "stop", id };
  const cancelled = await api.send(cancel, human);
  const repeated = await api.send(cancel, human);
  assert.deepEqual(
    [cancelled.status, cancelled.error, repeated.error],
    ["cancelled", undefined, undefined],
  );
});

await test("an answer that completes a held task returns it without an unbound error", async (t) => {
  const straight = FACTORIES.gated
    .replace("go | redo", "go")
    .replace(/\n      to:\n(?:        - .*\n)+/, "\n      to: end\n");
  const { api, human, id, gate } = await heldAtGate(t, straight);
  const done = await api.send({ kind: "answer", key: "a", id, gate, text: "go" }, human);
  assert.deepEqual([done.status, done.error], ["completed", undefined]);
});

await test("a full disk is named as the reason the host stopped", async (t) => {
  const root = await scratch(t);
  const exec = DatabaseSync.prototype.exec;
  let full = false;
  // SQLite itself reports the full disk: a cap of one page stands in for the device.
  /** @this {DatabaseSync} @param {string} sql */
  function cappedExec(sql) {
    if (full && sql === "BEGIN") exec.call(this, "PRAGMA max_page_count = 1");
    return exec.call(this, sql);
  }
  t.mock.method(DatabaseSync.prototype, "exec", cappedExec);
  const api = await open({ ...wiring(), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const dir = await factory(root, FACTORIES.gated);
  full = true;
  await assert.rejects(api.send({ ...start(dir), request: "x".repeat(200_000) }), (error) => {
    assert.match(String(error), /database or disk is full/);
    return refusal("uncertain")(error);
  });
});

await test("a workspace that returns a relative directory fails the task with worker", async (t) => {
  const root = await scratch(t);
  const workspace = Object.assign(async () => ({ dir: "work/here" }), { version: "1" });
  const api = await open({ ...wiring(), workspace, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.checked)));
  await until(api, id);
  const { status, dir, error } = await api.read(id);
  assert.deepEqual([status, dir, error?.code], ["failed", undefined, "worker"]);
});

await test("two stages staffed by one worker each have their own session", async (t) => {
  const root = await scratch(t);
  const yaml = FACTORIES.checked.replace(
    "worker: lead\n      prompt: Show it.",
    "worker: maker\n      prompt: Show it.",
  );
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, yaml)));
  const events = await until(api, id);
  await answerOpenGate(api, id, "redo", human);
  await until(api, id, events.length);
  const work = wired.calls.filter((call) => call.kind === "work");
  assert.deepEqual(
    work.map((call) => [call.stage, call.visit, call.worker, call.session]),
    [
      ["make", 1, "maker", `${id}/make`],
      ["show", 2, "maker", `${id}/show`],
      ["make", 3, "maker", `${id}/make`],
      ["show", 4, "maker", `${id}/show`],
    ],
  );
});

await test("a turn that rejects with a value that cannot be printed fails its task and leaves the host open", async (t) => {
  const root = await scratch(t);
  const turn = Object.assign(async () => Promise.reject(Object.create(null)), { version: "1" });
  const api = await open({ ...wiring(), turn, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const dir = await factory(root, FACTORIES.gated);
  const { id } = await api.send(start(dir));
  await until(api, id);
  const { status, error } = await api.read(id);
  assert.deepEqual(
    [status, error?.code, error?.message],
    ["failed", "worker", "a rejection without a message ([object Object])"],
  );
  assert.equal((await api.send(start(dir, "second"))).status, "running", "the host takes commands");
});

await test("a judge that returns text, or work that returns a judgment, fails the task with worker", async (t) => {
  const root = await scratch(t);
  const dir = await factory(root, FACTORIES.looping);
  /** @type {[string, TurnScript][]} */
  const wrong = [
    ["judge", (x) => (x.kind === "judge" ? { text: "yes" } : undefined)],
    ["work", (x) => (x.kind === "work" ? { yes: true } : undefined)],
  ];
  for (const [kind, script] of wrong) {
    const api = await open({ ...wiring(script), home: join(root, `home-${kind}`), human: {} });
    t.after(() => api.close());
    const { id } = await api.send(start(dir));
    const events = await until(api, id);
    const { status, error } = await api.read(id);
    assert.deepEqual([status, error?.code, events.at(-1)?.data.kind], ["failed", "worker", kind]);
  }
});

// Another writer of a journal file, in its own process, so that a kill leaves its files as a crash would.
/** @param {string} path @param {string} body */
function writeJournal(path, body) {
  const code = `const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(path)});
    ${body}`;
  spawnSync(process.execPath, ["--no-warnings", "-e", code]);
}

const WAL_MODE = `db.exec("PRAGMA journal_mode = WAL");`;
const FORMAT_2 = `db.exec("CREATE TABLE t(x); PRAGMA user_version = 2");`;
const CUT_OFF = `db.exec("PRAGMA cache_size = 1; BEGIN EXCLUSIVE");
  db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(2_000_000));
  process.kill(process.pid, "SIGKILL");`;
const KILLED = `process.kill(process.pid, "SIGKILL");`;

/** @param {string} home @returns {Promise<Record<string, string>>} */
async function contentsOf(home) {
  /** @type {Record<string, string>} */
  const contents = {};
  for (const name of (await readdir(home)).toSorted()) {
    contents[name] = (await readFile(join(home, name))).toString("base64");
  }
  return contents;
}

/** @type {[string, string[], (path: string) => Promise<void>][]} */
const FOREIGN_HOMES = [
  [
    "format 2 with a transaction cut off",
    ["journal.db", "journal.db-journal"],
    async (path) => {
      writeJournal(path, FORMAT_2);
      writeJournal(path, CUT_OFF);
    },
  ],
  [
    "format 2 in write-ahead mode, closed cleanly",
    ["journal.db"],
    async (path) => writeJournal(path, WAL_MODE + FORMAT_2),
  ],
  [
    "format 2 with a write-ahead log and its index",
    ["journal.db", "journal.db-shm", "journal.db-wal"],
    async (path) => writeJournal(path, WAL_MODE + FORMAT_2 + KILLED),
  ],
  [
    "format 2 with a write-ahead log and no index",
    ["journal.db", "journal.db-wal"],
    async (path) => {
      writeJournal(path, WAL_MODE + FORMAT_2 + KILLED);
      await rm(`${path}-shm`);
    },
  ],
  [
    "a file that is no database",
    ["journal.db"],
    async (path) => writeFile(path, "notes about the journal\n".repeat(64)),
  ],
];

for (const [name, files, prepare] of FOREIGN_HOMES) {
  await test(`a refused home keeps its files and bytes: ${name}`, async (t) => {
    const home = join(await scratch(t), "home");
    await mkdir(home);
    await prepare(join(home, "journal.db"));
    const before = await contentsOf(home);
    assert.deepEqual(Object.keys(before), files, "the home as its writer left it");
    await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("unsupported"));
    const after = await contentsOf(home);
    assert.deepEqual(Object.keys(after), files, "the same files");
    assert.ok(JSON.stringify(after) === JSON.stringify(before), "the same bytes");
  });
}

await test("a format 1 journal that another tool switched to write-ahead mode returns to rollback mode", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  const events = await until(first, id);
  await first.close();
  writeJournal(join(home, "journal.db"), WAL_MODE);
  const next = await open({ ...wiring(), home, human: {} });
  assert.deepEqual(await until(next, id), events);
  assert.deepEqual((await readdir(home)).toSorted(), ["journal.db", "journal.db-journal"]);
  await next.close();
  const journal = new DatabaseSync(join(home, "journal.db"), { readOnly: true });
  t.after(() => journal.close());
  assert.equal(journal.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
});

await test("a home the process may not read or write is refused as invalid, with its cause", async (t) => {
  const root = await scratch(t);
  const sealed = join(root, "sealed");
  await mkdir(sealed, { mode: 0o555 });
  const unreadable = join(root, "unreadable");
  const made = await open({ ...wiring(), home: unreadable, human: {} });
  await made.close();
  await chmod(join(unreadable, "journal.db"), 0o000);
  for (const home of [sealed, unreadable]) {
    await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
      assert.match(String(error), /cannot be taken \(.*unable to open database file/);
      return refusal("invalid")(error);
    });
  }
});
