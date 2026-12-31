import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, open as openFile, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { open } from "../src/host/index.mjs";
import { exec as asked } from "./no-full-flush.mjs";
import {
  FACTORIES,
  factory,
  refusal,
  scratch,
  start,
  turns,
  until,
  waitFor,
  wiring,
  UNIX,
} from "./support.mjs";

// A waiting task in a home that is then opened under another turn version, which holds the task.
/** @param {import("node:test").TestContext} t @param {string} yaml */
async function heldAtGate(t, yaml) {
  const root = await scratch();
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

// Real time on purpose: Node runs a delay beyond a timer's range as 1 ms, and only a real timer
// shows whether a limit at the edge of that range outlasts a call of 20 ms.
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
  const root = await scratch();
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

await test("a client that edits a snapshot changes nothing: only a declared word satisfies the gate", async () => {
  const root = await scratch();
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
  const root = await scratch();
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

await test("a rollback journal of another format is refused with its home unchanged", async () => {
  const home = join(await scratch(), "home");
  await mkdir(home);
  const path = join(home, "journal.db");
  const other = new DatabaseSync(path);
  other.exec("CREATE TABLE t(x); PRAGMA user_version = 1; INSERT INTO t VALUES (1)");
  other.close();
  const before = await readFile(path);
  await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
    assert.match(String(error), /journal\.db holds format 1/);
    return refusal("unsupported")(error);
  });
  assert.deepEqual(await readdir(home), ["journal.db"]);
  assert.ok(before.equals(await readFile(path)), "journal.db bytes are unchanged");
});

await test("a journal cut off in the middle of a transaction opens at its last commit", async (t) => {
  const root = await scratch();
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
  const root = await scratch();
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
  for (let status = ""; status !== "completed"; { status } = await api.read(id)) await turns();
  for (let item = await feed.next(); !item.done; item = await feed.next()) seen.push(item.value);
  const types = seen.map((item) => item?.type);
  assert.equal(types.filter((type) => type === "progress").length, 1);
  assert.ok(types.indexOf("progress") < types.indexOf("returned"), types.join(" "));
  assert.equal(types.at(-1), "completed");
});

await test("watch closes when the task ends even if its cursor is beyond the last event", async (t) => {
  const root = await scratch();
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
    turns(50).then(() => "still open"),
  ]);
  assert.equal(result, "closed");
});

await test("the longest limit a timer can keep leaves a short call alone", async (t) => {
  const root = await scratch();
  const limits = { stall: 2 ** 31 - 1, wall: 2 ** 31 - 1 };
  const api = await open({ ...wiring(shortWork), limits, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const snapshot = await api.read(id);
  assert.equal(snapshot.status, "waiting", snapshot.error?.message);
});

await test("a changed workspace version holds a task that has no directory yet", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  /** @param {string} version @param {boolean} answers */
  const wired = (version, answers) => {
    const functions = wiring();
    const workspace = async () => (answers ? { dir: join(root, "space") } : new Promise(() => {}));
    return { ...functions, workspace: Object.assign(workspace, { version }) };
  };
  const first = await open({ ...wired("1", false), home, human: {} });
  const sent = await first.send(start(await factory(root, FACTORIES.checked)));
  const { id } = sent;
  for await (const event of first.watch(id)) if (event.type === "requested") break;
  await first.close();
  assert.deepEqual(sent, { id, status: "running", seq: 2 }, "it is in no stage yet");

  const moved = wired("2", true);
  const held = await open({ ...moved, home, human: {} });
  const snapshot = await held.read(id);
  assert.deepEqual(
    [snapshot.status, snapshot.dir, snapshot.error?.code],
    ["running", undefined, "unbound"],
  );
  assert.match(snapshot.error?.message ?? "", /workspace is pinned at version 1\b.*\b2\b/);
  await turns(10);
  assert.equal(moved.calls.length, 0, "a held task dispatches nothing");
  await held.close();
  const without = await open({ ...moved, workspace: undefined, home, human: {} });
  assert.equal((await without.read(id)).error?.code, "unbound", "a host that binds none");
  await without.close();

  const back = await open({ ...wired("1", true), home, human: {} });
  t.after(() => back.close());
  await until(back, id);
  const released = await back.read(id);
  assert.deepEqual(
    [released.status, released.dir, released.error],
    ["waiting", join(root, "space"), undefined],
  );
});

await test("a workspace function that changed leaves a task without repositories alone", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  const waiting = await first.read(id);
  await first.close();
  const next = await open({ ...wiring(), workspace: undefined, home, human: {} });
  t.after(() => next.close());
  assert.deepEqual(await next.read(id), waiting, "it never asks for a directory");
});

await test("a step or a workspace function that rejects fails the task with worker", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.checked);
  // A code that is none of API 1 stays with the function that gave it.
  const gone = Object.assign(new Error("the tool is gone"), { code: "ENOENT" });
  const refuse = Object.assign(async () => Promise.reject(gone), { version: "1" });
  for (const name of ["sound", "workspace"]) {
    const functions = wiring();
    const wired =
      name === "sound"
        ? { ...functions, after: { sound: refuse } }
        : { ...functions, workspace: refuse };
    const api = await open({ ...wired, home: join(root, `home-${name}`), human: {} });
    t.after(() => api.close());
    const { id } = await api.send(start(dir));
    const events = await until(api, id);
    const { status, error } = await api.read(id);
    assert.deepEqual(
      [status, error?.code, error?.message],
      ["failed", "worker", "the tool is gone"],
      name,
    );
    assert.equal(events.at(-1)?.data.kind, name === "sound" ? "after" : "workspace");
  }
});

await test("an answer sent the moment a host opens starts the next call once", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  const events = await until(first, id);
  const { gate } = await first.read(id);
  await first.close();
  // A function that takes a while, so the call is still running when the host looks again.
  const wired = wiring(async (x) => {
    await turns(3);
    return x.kind === "work" ? { text: "again" } : { yes: true };
  });
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  // No turn of the event loop passes between the open and the answer.
  await api.send({ kind: "answer", key: "at-once", id, gate: gate?.id, text: "redo" }, human);
  await until(api, id, events.length);
  const effects = wired.calls.map((call) => call.effect);
  assert.equal(new Set(effects).size, effects.length, `each effect is called once: ${effects}`);
});

await test("a stale gate is a conflict whatever the word is", async (t) => {
  const root = await scratch();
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
  const root = await scratch();
  /** @type {unknown[]} */
  const thrown = [];
  /** @type {Report | undefined} */
  let late;
  /** @type {TurnScript} */
  const script = (x) => {
    if (x.kind !== "work") return undefined;
    late = x.report;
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
  const human = {};
  const api = await open({ ...wiring(script), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const progress = [];
  for await (const item of api.watch(id)) {
    if (item.type === "progress") progress.push(item.data.note);
    if (item.type === "gate.opened") break;
  }
  assert.equal(thrown.length, 4);
  for (const error of thrown) refusal("invalid")(error);
  // The call has settled: a report made now is ignored and reaches no watcher, a wrong one too.
  const feed = api.watch(id, (await api.read(id)).seq);
  const next = feed.next();
  await turns();
  late?.({ note: "late" });
  late?.(/** @type {any} */ ("late"));
  await api.send({ kind: "annotate", key: "after", id, type: "note" }, human);
  assert.equal((await next).value?.type, "annotated");
  await feed.return?.();
  assert.deepEqual(progress, ["half"], "only the object reached the watcher");
});

await test("a result that cannot be recorded stops the host; the next open repeats the call", async (t) => {
  const root = await scratch();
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
  const root = await scratch();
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
  const root = await scratch();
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
  const root = await scratch();
  const workspace = Object.assign(async () => ({ dir: "work/here" }), { version: "1" });
  const api = await open({ ...wiring(), workspace, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.checked)));
  await until(api, id);
  const { status, dir, error } = await api.read(id);
  assert.deepEqual([status, dir, error?.code], ["failed", undefined, "worker"]);
});

await test("two stages staffed by one worker share its session, over every visit", async (t) => {
  const root = await scratch();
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
      ["make", 1, "maker", `${id}/worker/maker`],
      ["show", 2, "maker", `${id}/worker/maker`],
      ["make", 3, "maker", `${id}/worker/maker`],
      ["show", 4, "maker", `${id}/worker/maker`],
    ],
  );
});

await test("a turn that rejects with a value that cannot be printed fails its task and leaves the host open", async (t) => {
  const root = await scratch();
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

await test("a call that returns what another kind of call returns fails the task and says what is missing", async (t) => {
  const root = await scratch();
  // Each row: the kind of call, what it returns, and the field that is missing.
  /** @type {[string, unknown, string][]} */
  const wrong = [
    ["judge", { text: "yes" }, "yes"],
    ["work", { yes: true }, "text"],
    ["work", { ok: true }, "text"],
    ["work", { dir: root }, "text"],
    ["work", {}, "text"],
    ["after", { ok: true }, "text"],
    ["workspace", {}, "dir"],
  ];
  const flow = FACTORIES.checked.replace("to: make", "to: [{stage: make, when: It is clear.}]");
  const dir = await factory(root, flow);
  for (const [index, [kind, returned, field]] of wrong.entries()) {
    const wired = wiring((x) => (x.kind === kind ? returned : { yes: true, text: "x" }));
    const other = Object.assign(async () => returned, { version: "1" });
    if (kind === "after") wired.after = { sound: other };
    if (kind === "workspace") wired.workspace = other;
    const api = await open({ ...wired, home: join(root, `home-${index}`), human: {} });
    t.after(() => api.close());
    const { id } = await api.send(start(dir));
    const events = await until(api, id);
    const { status, error } = await api.read(id);
    assert.deepEqual([status, error?.code, events.at(-1)?.data.kind], ["failed", "worker", kind]);
    assert.match(error?.message ?? "", new RegExp(`\\b${kind}\\b.*\\b${field}\\b`));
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

/** @param {string} path @param {string} sql */
function fill(path, sql) {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
}

const WAL_MODE = `db.exec("PRAGMA journal_mode = WAL");`;
const FORMAT_1 = `db.exec("CREATE TABLE t(x); PRAGMA user_version = 1");`;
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

// What a home of format 1 holds, read by a connection of its own after the host has gone.
/** @param {string} home */
function foreignJournal(home) {
  const journal = new DatabaseSync(join(home, "journal.db"));
  try {
    return {
      format: journal.prepare("PRAGMA user_version").get()?.user_version,
      tables: journal
        .prepare("SELECT name FROM sqlite_schema")
        .all()
        .map((row) => row.name),
      rows: journal.prepare("SELECT count(*) AS n FROM t").get()?.n,
    };
  } finally {
    journal.close();
  }
}

/** @type {[string, (path: string) => Promise<void>][]} */
const CLOSED_CLEANLY = [
  ["rollback mode", async (path) => writeJournal(path, FORMAT_1)],
  ["write-ahead mode", async (path) => writeJournal(path, WAL_MODE + FORMAT_1)],
  ["a file that is no database", async (path) => writeFile(path, "notes\n".repeat(256))],
  ["a database that states no format", async (path) => fill(path, "CREATE TABLE t(x)")],
  ["a format and no table", async (path) => fill(path, "PRAGMA user_version = 1")],
  [
    "a journal whose first page is damaged",
    async (path) => {
      await (await open({ ...wiring(), home: dirname(path), human: {} })).close();
      const file = await openFile(path, "r+");
      // Past the header of the file, which still says SQLite, lies the list of its tables.
      await file.write(Buffer.alloc(100, 0xff), 0, 100, 100);
      await file.close();
    },
  ],
];

for (const [name, prepare] of CLOSED_CLEANLY) {
  await test(`a foreign home closed cleanly keeps its file list and bytes: ${name}`, async () => {
    const home = join(await scratch(), "home");
    await mkdir(home);
    await prepare(join(home, "journal.db"));
    const before = await contentsOf(home);
    assert.deepEqual(Object.keys(before), ["journal.db"]);
    await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("unsupported"));
    assert.deepEqual(await contentsOf(home), before);
  });
}

const ROW = `db.exec("INSERT INTO t VALUES (1)");`;
/** @type {[string, (path: string) => Promise<void>][]} */
const WRITER_DIED = [
  [
    "in the middle of a transaction",
    async (path) => {
      writeJournal(path, FORMAT_1 + ROW);
      writeJournal(path, CUT_OFF);
    },
  ],
  ["in write-ahead mode", async (path) => writeJournal(path, WAL_MODE + FORMAT_1 + ROW + KILLED)],
  [
    "in write-ahead mode, its index lost",
    async (path) => {
      writeJournal(path, WAL_MODE + FORMAT_1 + ROW + KILLED);
      await rm(`${path}-shm`);
    },
  ],
];

for (const [name, prepare] of WRITER_DIED) {
  await test(`a foreign home whose writer died is refused with nothing of this host in it: ${name}`, async () => {
    const home = join(await scratch(), "home");
    await mkdir(home);
    await prepare(join(home, "journal.db"));
    assert.ok((await readdir(home)).length > 1, "the writer left its log beside the journal");
    await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
      assert.match(String(error), /journal\.db holds format 1/);
      return refusal("unsupported")(error);
    });
    const files = await readdir(home);
    assert.deepEqual(
      files.filter((file) => !file.startsWith("journal.db")),
      [],
      "no file of this host",
    );
    assert.deepEqual(
      foreignJournal(home),
      { format: 1, tables: ["t"], rows: 1 },
      "as its writer committed it",
    );
  });
}

await test("a journal of this host that another tool switched to write-ahead mode returns to rollback mode", async (t) => {
  const root = await scratch();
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

await test("the connection that writes the journal asks for the full flush before its first transaction", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  /** @type {{ db: DatabaseSync, sql: string }[]} */
  const ran = [];
  // This one journal runs what the host asks for, past the preload that spares the other tests.
  /** @this {DatabaseSync} @param {string} sql */
  function seenExec(sql) {
    ran.push({ db: this, sql });
    return asked.call(this, sql);
  }
  t.mock.method(DatabaseSync.prototype, "exec", seenExec);
  for (const opening of ["creating", "reopening"]) {
    ran.length = 0;
    const api = await open({ ...wiring(), home, human: {} });
    const { db, sql } = ran[0] ?? {};
    assert.match(sql ?? "", /^PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;.* BEGIN/, opening);
    assert.ok(
      ran.every((call) => call.db === db),
      "one connection writes the journal",
    );
    const { synchronous } = db?.prepare("PRAGMA synchronous").get() ?? {};
    const { fullfsync } = db?.prepare("PRAGMA fullfsync").get() ?? {};
    assert.deepEqual({ synchronous, fullfsync }, { synchronous: 2, fullfsync: 1 }, opening);
    // One task is started as in production: its commits wait for the storage.
    if (opening === "creating") {
      const events = await until(api, (await api.send(start(dir))).id);
      const commits = ran.filter((call) => call.sql === "COMMIT" && call.db === db).length;
      assert.ok(events.length > 0 && commits > 0, `${commits} commits on that connection`);
    }
    await api.close();
  }
});

await test(
  "a home the process may not read or write is refused at open as invalid, with its cause",
  UNIX,
  async () => {
    const root = await scratch();
    /** @param {string} name @param {number} homeMode @param {number} journalMode */
    const homeWith = async (name, homeMode, journalMode) => {
      const home = join(root, name);
      const made = await open({ ...wiring(), home, human: {} });
      await made.close();
      await chmod(join(home, "journal.db"), journalMode);
      await chmod(home, homeMode);
      return home;
    };
    const empty = join(root, "empty");
    await mkdir(empty, { mode: 0o555 });
    const homes = [
      empty,
      await homeWith("unreadable-journal", 0o755, 0o000),
      await homeWith("read-only-journal", 0o755, 0o444),
      await homeWith("read-only-home", 0o555, 0o644),
    ];
    try {
      for (const home of homes) {
        await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
          assert.match(String(error), /cannot be taken \(.*EACCES/);
          return refusal("invalid")(error);
        });
      }
    } finally {
      // The scratch directory is removed afterwards, which needs its directories writable again.
      for (const home of homes) await chmod(home, 0o755);
    }
  },
);

// A host in another process that commits large results without a pause, task after task.
const HOLDER = `
  const { open } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "../src/host/index.mjs")).href)});
  const [home, dir] = process.argv.slice(1);
  const turn = async (x) => (x.kind === "work" ? { text: "y".repeat(400_000) } : { yes: x.prompt.startsWith("Another") });
  turn.version = "1";
  const api = await open({ home, turn, human: {} });
  for (let i = 0; ; i++) {
    const { id } = await api.send({ kind: "start", key: "k" + i, dir, request: "hold" });
    for await (const event of api.watch(id)) if (event.type === "returned") process.stdout.write("up");
  }`;

await test("every second writer is refused with conflict while the holder commits", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.looping);
  const args = ["--no-warnings", "--input-type=module", "-e", HOLDER, home, dir];
  const holder = spawn(process.execPath, args);
  t.after(() => holder.kill("SIGKILL"));
  await new Promise((up) => holder.stdout?.once("data", up));
  /** @type {Record<string, number>} */
  const codes = {};
  for (let attempt = 0; attempt < 300; attempt++) {
    await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
      const code = error instanceof Error && "code" in error ? String(error.code) : String(error);
      codes[code] = (codes[code] ?? 0) + 1;
      return true;
    });
  }
  assert.deepEqual(codes, { conflict: 300 });
});

// The host itself, in a process that may not grow a file past the limit: the commit of a large
// result is killed after it has written part of journal.db. Node ignores SIGXFSZ; adding and
// removing a listener restores the default, which kills.
const CUT_OFF_HOST = `
  process.on("SIGXFSZ", () => {});
  process.removeAllListeners("SIGXFSZ");
  const { open } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "../src/host/index.mjs")).href)});
  const { wiring, start } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "support.mjs")).href)});
  const [home, dir] = process.argv.slice(1);
  const big = wiring(() => ({ text: "x".repeat(1_000_000) }));
  const api = await open({ ...big, home, human: {} });
  const { id } = await api.send(start(dir));
  // Not cut off, it ends by itself at the gate.
  for await (const { type } of api.watch(id)) if (type === "gate.opened") process.exit();`;

await test(
  "a home whose last commit was cut off opens and finishes the pending call",
  UNIX,
  async (t) => {
    const root = await scratch();
    const home = join(root, "home");
    const dir = await factory(root, FACTORIES.gated);
    const limited = 'ulimit -f 256; exec "$0" --no-warnings --input-type=module -e "$1" "$2" "$3"';
    const args = ["-c", limited, process.execPath, CUT_OFF_HOST, home, dir];
    const run = spawnSync("/bin/bash", args, { encoding: "utf8" });
    assert.equal(run.signal, "SIGXFSZ", `the writer died in its commit: ${run.stderr}`);
    assert.deepEqual((await readdir(home)).toSorted(), ["journal.db", "journal.db-journal"]);
    const wired = wiring();
    const api = await open({ ...wired, home, human: {} });
    t.after(() => api.close());
    const feed = api.watch(null);
    const { value: started } = await feed.next();
    await feed.return?.();
    assert.ok(started, "the committed start is in the journal");
    const events = await until(api, started.id);
    assert.equal(events.at(-1)?.type, "gate.opened");
    assert.equal(wired.calls[0]?.effect, `${started.id}.1`, "the pending call is made again");
  },
);

await test("a home whose journal is a directory is refused at open as invalid", async () => {
  const home = join(await scratch(), "home");
  await mkdir(join(home, "journal.db"), { recursive: true });
  await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
    assert.match(String(error), /cannot be taken/);
    return refusal("invalid")(error);
  });
});

for (const name of ["relative", "percent%20sign", "back\\slash", "not/yet/there"]) {
  await test(`a ${name} home opens a second time`, async (t) => {
    const root = await scratch();
    const dir = await factory(root, FACTORIES.gated);
    const cwd = process.cwd();
    process.chdir(root);
    t.after(() => process.chdir(cwd));
    const home = name === "relative" ? "home" : join(root, name);
    const first = await open({ ...wiring(), home, human: {} });
    const { id } = await first.send(start(dir));
    await until(first, id);
    await first.close();
    const second = await open({ ...wiring(), home, human: {} });
    t.after(() => second.close());
    assert.equal((await second.read(id)).status, "waiting");
  });
}
