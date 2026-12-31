import { strict as assert } from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { reduce } from "../src/engine/reduce.mjs";
import { Feeds } from "../src/host/feeds.mjs";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import {
  EXTENSION,
  FACTORIES,
  factory,
  refusal,
  scratch,
  start,
  turns,
  until,
  waitFor,
  wiring,
} from "./support.mjs";

/** @param {import("node:test").TestContext} t @param {string} home @param {Wiring} wired @param {object} [human] */
async function boot(t, home, wired, human = {}) {
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  return { api, human };
}

/** @param {string} id @param {OpenGate | undefined} gate @param {string} text @param {string} [key] */
function answer(id, gate, text, key = `answer-${gate?.id}`) {
  return { kind: "answer", key, id, gate: gate?.id, text };
}

/** @param {JsonObject} data */
function timeless({ at: _at, ...data }) {
  return data;
}

/** A turn that stays open until the test releases it or the host aborts it. */
function slowTurn() {
  /** @type {AbortSignal[]} */
  const signals = [];
  /** @type {Report[]} */
  const reports = [];
  const wired = wiring(({ kind, signal, report }) => {
    if (kind !== "work") return undefined;
    signals.push(signal);
    reports.push(report);
    return new Promise(() => {});
  });
  return { wired, signals, reports };
}

await test("an exact duplicate returns the same task without another effect; other content conflicts", async (t) => {
  const root = await scratch();
  const wired = wiring();
  const { api, human } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.gated);
  const first = await api.send(start(dir));
  assert.equal((await api.send(start(dir))).id, first.id);
  await assert.rejects(api.send({ ...start(dir), request: "other" }), refusal("conflict"));
  await assert.rejects(api.send({ ...start(dir), by: "user:ana" }), refusal("conflict"));
  const events = await until(api, first.id);
  const { gate } = await api.read(first.id);
  await assert.rejects(
    api.send({ kind: "cancel", key: "start", id: first.id }, human),
    refusal("conflict"),
  );
  const go = answer(first.id, gate, "go", "decide");
  await api.send(go, human);
  await until(api, first.id, events.length);
  const done = await api.send(go, human);
  assert.equal(done.status, "completed", "a repeated answer returns the current snapshot");
  await assert.rejects(api.send({ ...go, note: "why" }, human), refusal("conflict"));
  assert.equal(wired.calls.filter((call) => call.kind === "work").length, 1);
  assert.equal(new Set(wired.calls.map((call) => call.effect)).size, wired.calls.length);
});

await test("a kind that is no name is invalid, and a request may be empty", async (t) => {
  const root = await scratch();
  const { api, human } = await boot(t, join(root, "home"), wiring());
  const begin = { ...start(await factory(root, FACTORIES.gated)), request: "" };
  const { id } = await api.send(begin);
  assert.equal((await api.watch(id).next()).value?.data.request, "");
  // As the name of a property a list of one text reads like the text.
  for (const command of [null, "cancel", { kind: ["cancel"], key: "stop", id }]) {
    await assert.rejects(api.send(command, human), refusal("invalid"));
  }
  for (const other of ["", 7, null, undefined, [id]]) {
    await assert.rejects(api.read(other), refusal("invalid"));
  }
});

await test("two starts sent together under one key make one task", async (t) => {
  const root = await scratch();
  const { api } = await boot(t, join(root, "home"), wiring());
  const dir = await factory(root, FACTORIES.gated);
  const [one, two] = await Promise.all([api.send(start(dir)), api.send(start(dir))]);
  assert.equal(one.id, two.id);
});

await test("a home has one writer; the second open is refused and the first keeps working", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const { api } = await boot(t, home, wiring());
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("conflict"));
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  assert.equal((await until(api, id)).at(-1)?.type, "gate.opened");
  await api.close();
  const next = await open({ ...wiring(), home, human: {} });
  assert.equal((await next.read(id)).status, "waiting");
  await next.close();
});

await test("cancelling during a turn aborts the call and drops its late result", async (t) => {
  const root = await scratch();
  /** @type {AbortSignal[]} */
  const signals = [];
  /** @type {((value: unknown) => void)[]} */
  const releases = [];
  const wired = wiring(({ signal }) => {
    signals.push(signal);
    return new Promise((resolve) => releases.push(resolve));
  });
  const { api, human } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  for await (const event of api.watch(id)) if (event.type === "requested") break;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(signals.length, 1, "the turn is running");
  await assert.rejects(
    api.send({ kind: "cancel", key: "stop", id, by: "user:ben" }),
    refusal("forbidden"),
  );
  const cancelled = await api.send({ kind: "cancel", key: "stop", id, by: "user:ben" }, human);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(signals[0]?.aborted, true);
  releases[0]?.({ text: "too late" });
  await new Promise((resolve) => setImmediate(resolve));
  const events = await until(api, id);
  assert.equal(events.at(-1)?.type, "cancelled");
  assert.equal(events.at(-1)?.data.by, "user:ben");
  assert.ok(events.every((event) => event.type !== "returned"));
  await assert.rejects(api.send(answer(id, undefined, "go"), human), refusal("invalid"));
  await assert.rejects(api.send({ kind: "cancel", key: "again", id }, human), refusal("conflict"));
});

await test("a stale gate is a conflict, an undeclared word is answer, and neither changes the task", async (t) => {
  const root = await scratch();
  const { api, human } = await boot(t, join(root, "home"), wiring());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const first = await until(api, id);
  const { gate, seq } = await api.read(id);
  await api.send(answer(id, gate, "redo"), human);
  await until(api, id, first.length);
  const again = await api.read(id);
  assert.notEqual(again.gate?.id, gate?.id, "each visit opens its own gate occurrence");
  await assert.rejects(api.send(answer(id, gate, "go", "late"), human), refusal("conflict"));
  for (const word of ["yes", "", "GO", "go | redo", 7, null, undefined]) {
    const wrong = { ...answer(id, again.gate, "go", `wrong-${word}`), text: word };
    await assert.rejects(api.send(wrong, human), refusal("answer"));
  }
  assert.deepEqual(await api.read(id), again);
  assert.ok(again.seq > seq);
  await assert.rejects(api.send(answer("absent", gate, "go", "nobody"), human), refusal("missing"));
});

await test("the human capability is the exact object of this open host", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const former = {};
  const first = await open({ ...wiring(), home, human: former });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  const { gate } = await first.read(id);
  await first.close();
  const { api, human } = await boot(t, home, wiring());
  for (const authority of [former, {}, undefined, true, "human", { ...human }]) {
    await assert.rejects(api.send(answer(id, gate, "go"), authority), refusal("forbidden"));
  }
  await assert.rejects(
    api.send({ ...answer(id, gate, "go"), human: true }, human),
    refusal("invalid"),
  );
  assert.equal((await api.send(answer(id, gate, "go"), human)).status, "running");
});

// The feeds alone, over a journal with nothing committed, so that the walk through the queue is
// what the next two tests spend their time on and what they can interleave with.
/** @param {number} n @returns {TaskEvent} */
const entered = (n) => ({ id: "t", seq: n, pos: n, type: "entered", data: {} });

// What a watcher was given: the seq of an event, the number of a report, or its end.
/** @param {Promise<IteratorResult<FeedItem>>} result */
async function seqOf(result) {
  const { value, done } = await result;
  return done ? "done" : "seq" in value ? value.seq : `report ${value.data.n}`;
}

/** @param {string | null} id */
function queued(id) {
  const journal = { last: () => 1, page: () => [] };
  const feeds = new Feeds(/** @type {any} */ (journal), () => true);
  const feed = feeds.watch(id, 0);
  return { feeds, feed };
}

await test("a watcher 20,000 items behind receives all of them in order", async () => {
  const { feeds, feed } = queued("t");
  const waiting = feed.next();
  await turns();
  // The watcher reads nothing more while the reports and the end of the task queue up for it.
  for (let n = 0; n < 20_000; n++) feeds.publish([{ id: "t", type: "progress", data: { n } }]);
  feeds.publish([{ id: "t", seq: 1, pos: 1, type: "completed", data: {} }]);
  const seen = [(await waiting).value];
  for await (const item of feed) seen.push(item);
  const end = seen.pop();
  assert.ok(seen.every((item, n) => item?.type === "progress" && item.data.n === n));
  assert.deepEqual([seen.length, end?.type], [20_000, "completed"]);
});

await test("a watcher in the middle of its queue loses, repeats and reorders nothing", async () => {
  const { feeds, feed } = queued("t");
  const first = feed.next();
  await turns();
  // What happens to another task is none of its business.
  feeds.publish([{ ...entered(9), id: "other" }]);
  feeds.publish([entered(1), { id: "t", type: "progress", data: { n: 1 } }, entered(2)]);
  assert.equal(await seqOf(first), 1);
  // These arrive while the watcher still holds two items it took with the first.
  feeds.publish([entered(3)]);
  feeds.publish([{ id: "t", type: "progress", data: { n: 2 } }, entered(4)]);
  const read = [];
  for (let count = 0; count < 5; count++) read.push(await seqOf(feed.next()));
  assert.deepEqual(read, ["report 1", 2, 3, "report 2", 4]);
  // A watcher that returns with items taken and not yet read gets none of them, nor later ones.
  feeds.publish([entered(5), entered(6), entered(7)]);
  assert.equal(await seqOf(feed.next()), 5);
  await feed.return?.();
  feeds.publish([entered(8)]);
  assert.deepEqual([await seqOf(feed.next()), await seqOf(feed.next())], ["done", "done"]);
  // A host that stops with a failure reaches a watcher at once, whatever it had taken.
  const other = queued(null);
  const waiting = other.feed.next();
  await turns();
  other.feeds.publish([entered(1), entered(2), entered(3)]);
  assert.equal(await seqOf(waiting), 1);
  const stopped = Object.assign(new Error("the disk is full"), {
    code: "uncertain",
    next: "Reopen.",
  });
  other.feeds.close(/** @type {any} */ (stopped));
  await assert.rejects(other.feed.next(), stopped);
  await assert.rejects(other.feed.next(), stopped);
  // A watcher that has read the end of its task has closed, whatever happens to the host later.
  const ended = queued("t");
  const last = ended.feed.next();
  await turns();
  ended.feeds.publish([{ ...entered(1), type: "completed" }]);
  assert.equal(await seqOf(last), 1);
  ended.feeds.close(/** @type {any} */ (stopped));
  assert.equal(await seqOf(ended.feed.next()), "done");
});

await test("no judge result can serve as an answer or as work", async (t) => {
  const root = await scratch();
  const { api } = await boot(
    t,
    join(root, "home"),
    wiring(() => ({ yes: true })),
  );
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const events = await until(api, id);
  assert.equal(events.at(-1)?.type, "failed");
  assert.equal((await api.read(id)).error?.code, "worker");
  assert.ok(events.every((event) => !event.type.startsWith("gate.")));
});

await test("a call with no progress report for limits.stall fails with timeout and is aborted", async (t) => {
  const root = await scratch();
  const { wired, signals, reports } = slowTurn();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api } = await boot(t, join(root, "home"), { ...wired, limits: { stall: 40 } });
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await waitFor(() => signals.length === 1);
  t.mock.timers.tick(39);
  await turns(5);
  assert.equal((await api.read(id)).status, "running", "the call has its whole stall period");
  reports[0]?.({ alive: true });
  t.mock.timers.tick(39);
  await turns(5);
  assert.equal((await api.read(id)).status, "running", "and the whole of it after a report");
  t.mock.timers.tick(1);
  const events = await until(api, id);
  assert.equal(events.at(-1)?.type, "failed");
  const snapshot = await api.read(id);
  assert.equal(snapshot.error?.code, "timeout");
  assert.match(snapshot.error?.message ?? "", /stall limit of 40 ms/);
  assert.equal(signals[0]?.aborted, true);
  assert.ok(
    events.every((event) => event.type !== "routed" || event.data.from === "start"),
    "a timeout never advances",
  );
});

await test("every progress report restarts the stall clock; the wall limit still ends the call", async (t) => {
  const root = await scratch();
  const { wired, reports } = slowTurn();
  const limits = { stall: 60, wall: 400 };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api } = await boot(t, join(root, "home"), { ...wired, limits });
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const feed = api.watch(id);
  await feed.next();
  await waitFor(() => reports.length === 1);
  // A report every 50 ms keeps the 60 ms stall clock from running out, eight times over.
  for (let elapsed = 50; elapsed <= 400; elapsed += 50) {
    assert.equal((await api.read(id)).status, "running", `still running before ${elapsed} ms`);
    reports[0]?.({ alive: true });
    t.mock.timers.tick(50);
    await turns(5);
  }
  let progress = 0;
  for await (const item of feed) if (item.type === "progress") progress += 1;
  const snapshot = await api.read(id);
  assert.equal(snapshot.error?.code, "timeout");
  assert.match(snapshot.error?.message ?? "", /wall limit of 400 ms/);
  assert.equal(progress, 8, "every report reached the watcher");
  assert.doesNotThrow(
    () => reports[0]?.({ late: true }),
    "a report after the call ended is ignored",
  );
});

await test("a function that rejects fails the task; uncertain keeps its code and says how to recover", async (t) => {
  const root = await scratch();
  const uncertain = Object.assign(new Error("the provider may have run it"), { code: "uncertain" });
  const wired = wiring((x) => {
    throw x.request === "do it" ? uncertain : new Error("out of disk");
  });
  const { api } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.gated);
  const first = await api.send(start(dir));
  await until(api, first.id);
  const { error } = await api.read(first.id);
  assert.equal(error?.code, "uncertain");
  assert.match(error?.next ?? "", new RegExp(`effect ${first.id}.1`));
  const second = await api.send({ ...start(dir, "second"), request: "again" });
  await until(api, second.id);
  const plain = (await api.read(second.id)).error;
  assert.deepEqual([plain?.code, wired.calls.length], ["worker", 2]);
  assert.doesNotMatch(plain?.next ?? "", /effect/, "there is nothing to look for");
});

await test("repositories without a workspace function, and a step without a binding, are unbound", async (t) => {
  const root = await scratch();
  const { turn, after, calls } = wiring();
  const { api } = await boot(t, join(root, "home"), { turn, after });
  const dir = await factory(root, FACTORIES.checked);
  await assert.rejects(api.send(start(dir)), refusal("unbound"));
  const bare = await open({ ...wiring(), after: {}, home: join(root, "other"), human: {} });
  t.after(() => bare.close());
  await assert.rejects(bare.send(start(dir)), (error) => {
    assert.equal(Object(error).path, `factory.yaml.blueprint.stages.make.${EXTENSION}.after`);
    return refusal("unbound")(error);
  });
  assert.equal(calls.length, 0);
});

await test("a workspace is prepared once and kept across a restart; results and answers survive it", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const before = wiring();
  const first = await open({ ...before, home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.checked)));
  const opened = await until(first, id);
  const waiting = await first.read(id);
  assert.equal(before.calls.filter((call) => "repositories" in call).length, 1);
  await first.close();

  const after = wiring();
  const { api, human } = await boot(t, home, after);
  assert.deepEqual(await api.read(id), waiting);
  await api.send({ ...answer(id, waiting.gate, "redo"), note: "tighter" }, human);
  await until(api, id, opened.length);
  assert.equal(
    after.calls.filter((call) => "repositories" in call).length,
    0,
    "workspace is not called again",
  );
  assert.ok(after.calls.every((call) => call.dir === waiting.dir));
  const rework = after.calls.find((call) => call.kind === "work" && call.stage === "make");
  const said = { review: { text: "redo", note: "tighter" } };
  assert.equal(rework?.previous, "show 2");
  assert.deepEqual(rework?.answers, said);
  assert.deepEqual(rework?.results, {
    make: { visit: 1, text: "make 1", added: "sound 1", answers: {} },
    show: { visit: 2, text: "show 2", answers: said },
  });
  assert.equal(rework?.session, before.calls.find((call) => call.stage === "make")?.session);
  const step = after.calls.find((call) => "text" in call && !("kind" in call));
  assert.deepEqual(
    [step?.text, step?.visit, Object.keys(/** @type {object} */ (step?.results))],
    ["make 3", 3, ["make", "show"]],
  );
});

await test("a changed binding holds a task at its gate and the pinned version releases it", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.checked)));
  const opened = await until(first, id);
  const waiting = await first.read(id);
  await first.close();

  for (const changed of ["sound", "turn"]) {
    const wired = wiring();
    const fn = changed === "turn" ? wired.turn : wired.after?.sound;
    Object.assign(/** @type {object} */ (fn), { version: "2" });
    const human = {};
    const held = await open({ ...wired, home, human });
    const snapshot = await held.read(id);
    assert.deepEqual({ ...snapshot, error: undefined }, { ...waiting, error: undefined }, changed);
    assert.equal(snapshot.error?.code, "unbound", changed);
    assert.match(snapshot.error?.message ?? "", new RegExp(`\\b${changed}\\b`));
    if (changed === "turn") {
      const answered = await held.send(answer(id, waiting.gate, "redo"), human);
      assert.deepEqual([answered.status, answered.error?.code], ["running", "unbound"]);
    }
    await turns(10);
    assert.equal(wired.calls.length, 0, "a held task dispatches nothing");
    await held.close();
  }

  const moved = wiring();
  Object.assign(/** @type {object} */ (moved.workspace), { version: "2" });
  const { api } = await boot(t, home, moved);
  const released = await api.read(id);
  assert.equal(
    released.error,
    undefined,
    "a changed workspace leaves a task that has its directory alone",
  );
  assert.equal(released.status, "running", "the answer given while held was recorded");
  await until(api, id, opened.length);
  assert.equal((await api.read(id)).status, "waiting");
  assert.equal(
    moved.calls.filter((call) => call.kind === "work").length,
    2,
    "the task continued on the pinned versions",
  );
});

await test("a journal of another format version is refused with its files unchanged", async () => {
  const root = await scratch();
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  await first.close();
  const journal = join(home, "journal.db");
  const db = new DatabaseSync(journal);
  db.exec("PRAGMA user_version = 1");
  db.close();
  const files = await readdir(home);
  const bytes = await readFile(journal);
  await assert.rejects(open({ ...wiring(), home, human: {} }), refusal("unsupported"));
  assert.deepEqual(await readdir(home), files);
  assert.ok(bytes.equals(await readFile(journal)));
});

await test("a journal of format 2, 3 or 4 is refused with its files unchanged, and this host's own journal opens again and its waiting task completes", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  const waiting = await first.read(id);
  await first.close();
  const journal = join(home, "journal.db");
  /** @param {number} format */
  const stamp = (format) => {
    const db = new DatabaseSync(journal);
    const before = db.prepare("PRAGMA user_version").get()?.user_version;
    db.exec(`PRAGMA user_version = ${format}`);
    db.close();
    return before;
  };
  assert.equal(stamp(6), 6, "this host writes format 6");
  for (const format of [2, 3, 4]) {
    stamp(format);
    const files = await readdir(home);
    const bytes = await readFile(journal);
    await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
      assert.match(String(error), new RegExp(`journal\\.db holds format ${format}`));
      return refusal("unsupported")(error);
    });
    assert.deepEqual(await readdir(home), files);
    assert.ok(bytes.equals(await readFile(journal)));
  }
  stamp(6);
  const { api, human } = await boot(t, home, wiring());
  assert.deepEqual(await api.read(id), waiting);
  await api.send(answer(id, waiting.gate, "go"), human);
  await until(api, id, waiting.seq);
  assert.equal((await api.read(id)).status, "completed");
});

await test("replaying the journal through the reducer gives the same records, state and pending work", async (t) => {
  const root = await scratch();
  const { api, human } = await boot(t, join(root, "home"), wiring());
  const dir = await factory(root, FACTORIES.checked);
  const { id } = await api.send(start(dir));
  const opened = await until(api, id);
  await api.send(
    { ...answer(id, (await api.read(id)).gate, "redo"), note: "again", by: "user:ana" },
    human,
  );
  const reopened = await until(api, id, opened.length);
  const waiting = await api.read(id);
  await api.send(answer(id, waiting.gate, "go"), human);
  const events = [...opened, ...reopened, ...(await until(api, id, waiting.seq))];
  const { plan } = await compile(dir);
  // An event the reducer did not announce is the next recorded input; the rest must follow from it.
  /** @type {TaskState | null} */
  let state = null;
  /** @type {EngineRecord[]} */
  let expected = [];
  /** @type {WorkRequest | null} */
  let pending = null;
  for (const event of events) {
    if (expected.length === 0) {
      const input = /** @type {EngineInput} */ ({ type: event.type, id, data: event.data });
      ({ state, records: expected, request: pending } = reduce(plan, state, input));
    }
    const record = expected.shift();
    assert.deepEqual(
      [record?.type, timeless(record?.data ?? {})],
      [event.type, timeless(event.data)],
      `event ${event.seq}`,
    );
    if (event.seq === waiting.seq) {
      assert.deepEqual(state?.gate, waiting.gate);
      assert.equal(pending, null);
    }
  }
  assert.deepEqual(expected, [], "the journal holds every record the reducer emitted");
  const done = await api.read(id);
  assert.deepEqual(
    [state?.status, state?.output, events.length],
    [done.status, done.output, done.seq],
  );
  assert.deepEqual(
    events.map((event) => event.seq),
    events.map((_, index) => index + 1),
  );
});

await test("the host fails a task before its 33rd visit", async (t) => {
  const root = await scratch();
  const wired = wiring((x) =>
    x.kind === "judge" ? { yes: x.prompt.startsWith("Another") } : undefined,
  );
  const { api } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(await factory(root, FACTORIES.looping)));
  const events = await until(api, id);
  assert.equal((await api.read(id)).error?.code, "limit");
  assert.equal(wired.calls.filter((call) => call.kind === "work").length, 32);
  assert.equal(events.findLast((event) => event.type === "entered")?.data.visit, 32);
});

await test("records carry what reproduces and measures a call, and keep prompts out", async (t) => {
  const root = await scratch();
  const began = performance.now();
  const usage = { input: 0, output: 12 };
  const wired = wiring((x) => (x.stage === "make" ? { text: "made", usage } : undefined));
  const { api } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(await factory(root, FACTORIES.checked)));
  const events = await until(api, id);
  const returned = events.filter((event) => event.type === "returned").map((event) => event.data);
  const turnInput = wired.calls.find((call) => call.stage === "make");
  assert.deepEqual(
    returned.map((data) => [data.kind, data.binding, data.usage, "bytes" in data]),
    [
      ["work", "turn@1", usage, true],
      ["after", "after:sound@1", undefined, false],
      ["work", "turn@1", null, true],
    ],
  );
  assert.equal(returned[0]?.bytes, Buffer.byteLength(JSON.stringify(turnInput)));
  assert.ok(events.every((event) => typeof event.data.at === "string"));
  const longest = Math.ceil(performance.now() - began);
  for (const { elapsed, effect } of returned) {
    assert.ok(Number.isInteger(elapsed) && typeof effect === "string");
    assert.ok(Number(elapsed) <= longest, `${elapsed} ms is no longer than the test`);
  }
  assert.doesNotMatch(
    JSON.stringify(events),
    /Make it well|Lead the task|"prompt":"(Make|Show) it/,
  );
  assert.equal(events.find((event) => event.type === "prepared")?.data.binding, "workspace@1");
});

await test("token usage of which one number is missing is unknown", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.gated);
  const partial = [{ input: 5 }, { output: 5 }, { input: "5", output: 5 }];
  const wired = wiring((x) => ({ text: "made", usage: partial[Number(x.request)] }));
  const { api } = await boot(t, join(root, "home"), wired);
  for (const request of partial.keys()) {
    const { id } = await api.send({ ...start(dir, `usage-${request}`), request: `${request}` });
    const events = await until(api, id);
    assert.equal(events.find((event) => event.type === "returned")?.data.usage, null);
  }
});

/** @param {unknown} version */
const versioned = (version) => Object.assign(async () => ({ text: "" }), { version });

await test("open refuses wiring that API 1 does not describe", async (t) => {
  const home = join(await scratch(), "home");
  const wired = wiring();
  /** @type {[string, unknown][]} */
  const wrong = [
    ["options", null],
    ["options", "home"],
    ["home", { home: "" }],
    ["home", { home: 7 }],
    ["human", { human: null }],
    ["human", { human: "me" }],
    ["turn", { turn: undefined }],
    ["turn", { turn: versioned("") }],
    ["turn", { turn: versioned(7) }],
    ["turn", { turn: { version: "1" } }],
    ["before", { before: null }],
    ["before", { before: 7 }],
    ["before.notes", { before: { notes: () => ({ text: "" }) } }],
    ["after", { after: null }],
    ["after", { after: 7 }],
    ["after.sound", { after: { sound: () => ({ text: "" }) } }],
    ["workspace", { workspace: null }],
    ["limits", { limits: null }],
    ["limits", { limits: 7 }],
    ["limits.stall", { limits: { stall: 0 } }],
    ["limits.stall", { limits: { stall: 0.5 } }],
    ["limits.stall", { limits: { stall: "50" } }],
    ["limits.stall", { limits: { stall: Number.POSITIVE_INFINITY } }],
    ["limits.wall", { limits: { wall: 2 ** 31 } }],
  ];
  for (const [path, change] of wrong) {
    const options = path === "options" ? change : { ...wired, home, human: {}, ...Object(change) };
    await assert.rejects(open(options), (error) => {
      assert.equal(Object(error).path, path, String(error));
      return refusal("invalid")(error);
    });
  }
  await boot(t, home, { ...wired, limits: { stall: 1, wall: 1 } });
});
