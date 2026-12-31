// Properties of the host over generated command sequences (API.md), held against a small model:
// two factories whose every step is known in advance, a table of keys, and the order API 1 gives
// the refusals. A start may name a stage to enter at and an ended task to continue, and a remark
// may land on any task. The host is closed and opened again at drawn points, also right after a
// command.
import { strict as assert } from "node:assert";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import * as fc from "fast-check";
import { open } from "../src/host/index.mjs";
import { durable, readLog } from "./durable.mjs";
import { settings } from "./property.mjs";
import { FACTORIES, factory, firstInputs, refusal, scratch, turns } from "./support.mjs";

const TURN = ["requested", "returned"];
const VISIT = ["routed", "entered", ...TURN];
// What each factory records from one pause to the next. `step` is the visits one round takes.
const FLOWS = {
  gated: {
    first: "draft",
    stage: "draft",
    step: 1,
    space: false,
    round: [...VISIT, "gate.opened"],
  },
  checked: {
    first: "make",
    stage: "show",
    step: 2,
    space: true,
    round: [...VISIT, ...TURN, ...VISIT, "gate.opened"],
  },
};
const REDO = ["gate.answered", ...TURN];
const GO = ["gate.answered", ...TURN, ...TURN, "routed", "completed"];
const SPENT = [...REDO, "routed", "failed"];
const GATE = { name: "review", prompt: "Good?", outputs: "go | redo" };
const LAST_VISIT = 32;

const opArb = fc.record({
  op: fc.oneof(
    { weight: 6, arbitrary: fc.constant("answer") },
    { weight: 3, arbitrary: fc.constant("start") },
    { weight: 2, arbitrary: fc.constantFrom("repeat", "annotate") },
    { weight: 1, arbitrary: fc.constantFrom("cancel", "reopen", "malformed", "lost") },
  ),
  flow: fc.constantFrom("gated", "checked"),
  task: fc.nat(7),
  key: fc.option(fc.nat(7), { nil: null }),
  word: fc.constantFrom("go", "redo", "redo", "redo", "nope", "go | redo", "Go"),
  gate: fc.constantFrom("open", "open", "open", "open", "stale", "none"),
  by: fc.constantFrom(undefined, undefined, "user:ana", "factory:shop"),
  note: fc.constantFrom(undefined, undefined, "Shorter.", ""),
  stage: fc.constantFrom(undefined, undefined, undefined, "pause", "first", "nowhere"),
  from: fc.constantFrom(undefined, undefined, "newest", "newest", "task", "absent"),
  authority: fc.constantFrom("human", "human", "human", "human", "other", "none", "earlier"),
  reopen: fc.constantFrom(false, false, false, true),
  cursor: fc.nat(40),
});

/** @type {HostOp} */
const GO_ON = {
  op: "answer",
  flow: "gated",
  task: 0,
  key: null,
  word: "go",
  gate: "open",
  by: undefined,
  note: undefined,
  stage: undefined,
  from: undefined,
  authority: "human",
  reopen: false,
  cursor: 0,
};
// One run through every refusal, end and way to continue that the property has to have met.
/** @type {HostOp[]} */
const EVERY_CASE = [
  { ...GO_ON, op: "start" },
  { ...GO_ON, op: "annotate" },
  { ...GO_ON, gate: "none" },
  { ...GO_ON, word: "nope" },
  { ...GO_ON, authority: "other" },
  GO_ON,
  { ...GO_ON, op: "annotate" },
  // Continues the completed task, then the task that did so, which is cancelled first.
  { ...GO_ON, op: "start", from: "task", stage: "first" },
  { ...GO_ON, op: "start", from: "newest" },
  { ...GO_ON, op: "start", from: "absent" },
  { ...GO_ON, op: "malformed" },
];

/** @param {JsonObject} command @returns {string} */
function contentOf(command) {
  const data = command.kind === "annotate" ? (command.data ?? {}) : undefined;
  return JSON.stringify({ ...command, data, note: command.note ?? null, by: command.by ?? null });
}

/** @param {JsonObject} object @returns {JsonObject} */
function given(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/** What the packet says the home holds after the commands sent so far. */
// Whether a field of this command has a shape API 1 refuses.
/** @param {JsonObject} command */
function misshapen(command) {
  const { kind, request, type, data, by, note } = command;
  if (kind === "start" && typeof request !== "string") return true;
  if (kind === "annotate" && (type === "" || Array.isArray(data))) return true;
  return [by, note].some((field) => field !== undefined && typeof field !== "string");
}

// A start: the task to continue is looked up first, then the stage in the plan just compiled.
/** @param {JsonObject} command @param {ModelTask | undefined} task @returns {Verdict} */
function opening(command, task) {
  if (command.from !== undefined && task === undefined) return { refusal: "missing" };
  if (task?.status === "waiting") return { refusal: "conflict" };
  if (command.stage === "nowhere") return { refusal: "invalid" };
  return { task: null, repeat: false };
}

// The task a command is about. A start that continues a task, and every other remark, looks for
// one that has ended; a start drawn to continue the newest takes the newest.
/** @param {HostOp} op @param {ModelTask[]} tasks */
function subject(op, tasks) {
  if (op.op === "start" && op.from === "newest") return tasks.at(-1);
  const ended = tasks.filter(({ status }) => status !== "waiting");
  const past = op.op === "start" || (op.op === "annotate" && op.reopen);
  const known = past && ended.length > 0 ? ended : tasks;
  return known[op.task % Math.max(known.length, 1)];
}

// The fields of a start: where it enters and the task it continues, when the draw says so.
/** @param {HostOp} op @param {string} id @returns {JsonObject} */
function starting(op, id) {
  const { first, stage: pause } = FLOWS[op.flow];
  const stage = op.stage && { pause, first, nowhere: "nowhere" }[op.stage];
  const from = op.from === "absent" ? op.from : op.from && id;
  return { kind: "start", request: op.word, ...given({ stage, from }) };
}

// The fields of a remark: the word is its kind; the gate draw decides what data it carries.
/** @param {HostOp} op @returns {JsonObject} */
function remarking(op) {
  const data = { open: { text: op.note ?? null }, stale: [op.word], none: undefined }[op.gate];
  return { kind: "annotate", type: op.word === "Go" ? "" : op.word, ...given({ data }) };
}

class Model {
  /** @type {ModelTask[]} */
  tasks = [];
  /** @type {Map<string, { content: string, task: ModelTask, command: JsonObject }>} */
  keys = new Map();
  fresh = 0;

  // The refusal API 1 gives this command, or the task it acts on and whether it is a repeat.
  /** @param {JsonObject} command @param {boolean} authorised @returns {Verdict} */
  judge(command, authorised) {
    const { kind, key, id, gate, text } = command;
    if (!["start", "answer", "cancel", "annotate"].includes(String(kind))) {
      return { refusal: "invalid" };
    }
    if (misshapen(command)) return { refusal: "invalid" };
    if (kind !== "start" && !authorised) return { refusal: "forbidden" };
    const earlier = this.keys.get(String(key));
    if (earlier !== undefined) {
      if (earlier.content !== contentOf(command)) return { refusal: "conflict" };
      return { task: earlier.task, repeat: true };
    }
    const task = this.tasks.find((known) => known.id === (kind === "start" ? command.from : id));
    if (kind === "start") return opening(command, task);
    if (task === undefined) return { refusal: "missing" };
    if (kind === "annotate") return { task, repeat: false };
    if (task.status !== "waiting") return { refusal: "conflict" };
    if (kind === "cancel") return { task, repeat: false };
    if (gate !== task.gate) return { refusal: "conflict" };
    return text === "go" || text === "redo" ? { task, repeat: false } : { refusal: "answer" };
  }

  /** @param {ModelTask} task @param {string[]} types @param {JsonObject} first */
  record(task, types, first) {
    for (const [index, type] of types.entries()) task.events.push([type, index === 0 ? first : {}]);
  }

  // The task runs to its next gate. A start that names a stage enters there without a transition,
  // and at the stage of the gate it has one visit to make.
  /** @param {ModelTask} task @param {unknown} [entry] */
  pause(task, entry) {
    const { stage, step, round } = FLOWS[task.flow];
    task.visit += entry === stage ? 1 : step;
    task.gate = `${task.id}.v${task.visit}.g0`;
    const direct = entry === stage ? ["entered", ...TURN, "gate.opened"] : round.slice(1);
    this.record(task, entry === undefined ? round : direct, {});
  }

  /** @param {JsonObject} command @param {string} id @param {FlowName} flow @param {string} dir @returns {ModelTask} */
  start(command, id, flow, dir) {
    const from = this.tasks.find((known) => known.id === command.from) ?? null;
    const { stage } = FLOWS[flow];
    const begun = { status: /** @type {const} */ ("waiting"), stage, visit: 0, end: null };
    /** @type {ModelTask} */
    const task = {
      id,
      flow,
      chain: from?.chain ?? id,
      from,
      ...begun,
      gate: null,
      output: null,
      events: [],
    };
    const { request, by = null, stage: entry = null } = command;
    this.record(task, ["started"], {
      factory: dir,
      request,
      by,
      stage: entry,
      from: from?.id ?? null,
    });
    if (FLOWS[flow].space) this.record(task, ["requested", "prepared"], {});
    this.pause(task, command.stage);
    this.tasks.push(task);
    return task;
  }

  /** @param {JsonObject} command @param {ModelTask} task */
  apply(command, task) {
    const by = command.by ?? null;
    if (command.kind === "annotate") {
      const { type, data = {} } = command;
      this.record(task, ["annotated"], { type, data, by, stage: task.stage, visit: task.visit });
      return;
    }
    const { gate } = task;
    task.gate = null;
    if (command.kind === "cancel") {
      task.status = "cancelled";
      this.record(task, ["cancelled"], { by });
      task.end = task.events.length;
      return;
    }
    const answer = { gate, name: GATE.name, text: command.text, note: command.note ?? null, by };
    if (command.text === "go") {
      task.status = "completed";
      task.output = `${FLOWS[task.flow].stage} ${task.visit}`;
      this.record(task, GO, answer);
    } else if (task.visit === LAST_VISIT) {
      task.status = "failed";
      this.record(task, SPENT, answer);
    } else if (task.visit + FLOWS[task.flow].step > LAST_VISIT) {
      // One visit is left where the round needs two: the task fails on the way to the second.
      task.status = "failed";
      task.visit += 1;
      task.stage = FLOWS[task.flow].first;
      this.record(task, [...REDO, ...VISIT, ...TURN, "routed", "failed"], answer);
    } else {
      this.record(task, REDO, answer);
      this.pause(task);
    }
    if (task.status !== "waiting") task.end = task.events.length;
  }

  /** @param {ModelTask} task @param {string} space @param {unknown} since When its last gate opened. */
  snapshot(task, space, since) {
    const { id, status, gate, output, flow } = task;
    return given({
      id,
      status,
      seq: task.events.length,
      stage: task.stage,
      dir: FLOWS[flow].space ? space : undefined,
      gate: gate === null ? undefined : { id: gate, ...GATE },
      waits:
        gate === null ? undefined : { for: GATE.name, who: "person", says: GATE.prompt, since },
      output: output ?? undefined,
    });
  }
}

/** One home under test, with the model beside it and everything its feed delivered live. */
class Home {
  model = new Model();
  /** @type {TaskEvent[]} */
  live = [];
  human = {};
  earlier = {};
  /** @type {Set<string>} */
  refused = new Set();

  /** @param {string} root @param {Record<FlowName, string>} dirs */
  constructor(root, dirs) {
    this.root = root;
    this.dirs = dirs;
    this.store = join(root, "store");
  }

  async open() {
    this.earlier = this.human;
    this.human = {};
    const wired = durable(this.store);
    this.api = await open({ ...wired, home: join(this.root, "home"), human: this.human });
    this.feed = this.api.watch(null, this.live.at(-1)?.pos ?? 0);
  }

  async reopen() {
    const { api, feed } = this.host();
    const pending = feed.next();
    await api.close();
    const ended = await pending;
    // A commit that the feed had not handed over yet may still arrive; the close ends it after.
    if (!ended.done) assert.equal((await feed.next()).done, true, "close ends the home feed");
    await this.open();
  }

  host() {
    assert.ok(this.api && this.feed);
    return { api: this.api, feed: this.feed };
  }

  // Take from the live feed until it has delivered everything the model holds.
  async drain() {
    const { feed } = this.host();
    const total = this.model.tasks.reduce((sum, task) => sum + task.events.length, 0);
    while (this.live.length < total) {
      const { value } = await feed.next();
      assert.ok(value && "pos" in value, "the home feed carries committed events only");
      assert.ok(value.pos > (this.live.at(-1)?.pos ?? 0), "pos rises with every event");
      this.live.push(value);
    }
  }

  /** @param {unknown} id @param {number} after @param {number} count @returns {Promise<FeedItem[]>} */
  async replay(id, after, count) {
    const feed = this.host().api.watch(id, after);
    const items = [];
    while (items.length < count) {
      const { value } = await feed.next();
      assert.ok(value, "a watcher receives every committed event after its cursor");
      items.push(value);
    }
    await feed.return?.();
    return items;
  }

  // Nothing is committed beyond what the model holds: the feed has no further event.
  async settled() {
    const feed = this.host().api.watch(null, this.live.at(-1)?.pos ?? 0);
    const idle = turns(2).then(() => "idle");
    assert.equal(await Promise.race([feed.next(), idle]), "idle", "no event beyond the model");
    await feed.return?.();
  }

  /** @param {ModelTask} task @param {number} cursor */
  async verify(task, cursor) {
    const { api } = this.host();
    const { error, ...snapshot } = await api.read(task.id);
    const events = this.live.filter((event) => event.id === task.id);
    const since = events.findLast(({ type }) => type === "gate.opened")?.data.at;
    assert.deepEqual(snapshot, this.model.snapshot(task, join(this.store, "space"), since));
    assert.equal(error?.code, task.status === "failed" ? "limit" : undefined);
    assert.deepEqual(
      events.map((event) => [event.seq, event.type]),
      task.events.map(([type], index) => [index + 1, type]),
      "the events of a task are the ones the model expects, numbered from 1 without a gap",
    );
    for (const [index, [, data]] of task.events.entries()) {
      assert.deepEqual(given({ ...events[index]?.data, ...data }), events[index]?.data);
    }
    const after = cursor % (events.length + 1);
    const replayed = await this.replay(task.id, after, events.length - after);
    assert.deepEqual(replayed, events.slice(after), "replay from a cursor equals the live stream");
  }

  async verifyAll() {
    for (const task of this.model.tasks) await this.verify(task, 0);
    await this.settled();
  }

  /** @param {HostOp} op @returns {JsonObject | null} */
  command(op) {
    const { model } = this;
    const key = op.key === null ? `fresh-${model.fresh++}` : `key-${op.key}`;
    const sender = given({ by: op.by });
    const task = subject(op, model.tasks);
    const id = task?.id ?? "nobody";
    if (op.op === "start") return { key, dir: this.dirs[op.flow], ...starting(op, id), ...sender };
    if (op.op === "annotate") return { key, id, ...remarking(op), ...sender };
    if (op.op === "lost")
      return { kind: "start", key, dir: join(this.root, "absent"), request: "r" };
    if (op.op === "malformed") {
      const shapes = [
        { kind: "publish", key },
        { kind: "start", key, dir: this.dirs[op.flow] },
        { kind: "cancel", key, id: model.tasks[0]?.id ?? "none", by: 7 },
        { kind: "answer", key, id: "none", gate: "none", text: "go", note: 7 },
      ];
      return shapes[op.task % shapes.length] ?? null;
    }
    if (op.op === "repeat") {
      const sent = [...model.keys.values()];
      return sent[op.task % Math.max(sent.length, 1)]?.command ?? null;
    }
    if (op.op === "cancel") return { kind: "cancel", key, id, ...sender };
    const stale = `${id}.v${(task?.visit ?? 1) - 1}.g0`;
    const gate = op.gate === "open" ? (task?.gate ?? stale) : op.gate === "stale" ? stale : "none";
    return { kind: "answer", key, id, gate, text: op.word, ...given({ note: op.note }), ...sender };
  }

  /** @param {HostOp} op */
  async act(op) {
    if (op.op === "reopen") {
      await this.reopen();
      await this.verifyAll();
      return;
    }
    // To continue the newest task, end it first: so chains of tasks grow in a run.
    if (
      op.op === "start" &&
      op.from === "newest" &&
      this.model.tasks.at(-1)?.status === "waiting"
    ) {
      const task = this.model.tasks.length - 1;
      await this.act({ ...op, op: "cancel", task, key: null, authority: "human", reopen: false });
    }
    const command = this.command(op);
    if (command === null) return;
    const authorities = { human: this.human, other: {}, none: undefined, earlier: this.earlier };
    const authority = authorities[op.authority];
    const verdict = this.model.judge(command, authority === this.human);
    if (op.op === "lost") Object.assign(verdict, { refusal: verdict.refusal ?? "invalid" });
    const { api } = this.host();
    if (verdict.refusal !== undefined) {
      await assert.rejects(api.send(command, authority), refusal(verdict.refusal), op.op);
      this.refused.add(verdict.refusal);
      await this.verifyAll();
      return;
    }
    const sent = await api.send(command, authority);
    let { task } = verdict;
    if (verdict.repeat) {
      assert.deepEqual(sent, await api.read(sent.id), "a repeat returns the current snapshot");
    } else {
      task ??= this.model.start(command, sent.id, op.flow, this.dirs[op.flow]);
      if (command.kind !== "start") this.model.apply(command, task);
      this.model.keys.set(String(command.key), { content: contentOf(command), task, command });
    }
    assert.equal(sent.id, task?.id);
    if (op.reopen) await this.reopen();
    await this.drain();
    if (task) await this.verify(task, op.cursor);
    await this.settled();
  }

  // What a call shows of the chain its task is in: the sessions of the first task, and the task
  // and directory a workspace continues.
  /** @param {JsonObject} call */
  continued(call) {
    const task = this.model.tasks.find((known) => known.id === call.task);
    assert.ok(task);
    if ("session" in call) assert.ok(String(call.session).startsWith(`${task.chain}/`));
    if (!("repositories" in call)) return;
    const dir =
      task.from !== null && FLOWS[task.from.flow].space ? join(this.store, "space") : null;
    assert.deepEqual(call.from, task.from === null ? null : { task: task.from.id, dir });
  }

  // started says what a continuation begins with: what the events of the named task add up to,
  // over what that task began with itself.
  /** @param {ModelTask} task */
  inherited(task) {
    const { from } = task;
    const begun = this.live.find((event) => event.id === task.id);
    if (from === null) return assert.equal(begun?.data.inherited, null);
    const [first, ...events] = this.live.filter((event) => event.id === from.id);
    const before = /** @type {Inherited | null} */ (first?.data.inherited);
    let last = before?.last ?? null;
    const results = { ...before?.results };
    for (const { type, data } of events) {
      const stage = String(data.stage);
      if (type === "returned" && data.kind === "work") {
        results[stage] = { visit: 0, text: String(data.text), answers: {} };
        last = stage;
      } else if (type === "returned" && data.kind === "after") {
        Object.assign(results[stage] ?? {}, { added: String(data.text) });
      } else if (type === "gate.answered") {
        const answer = { text: String(data.text), note: /** @type {string | null} */ (data.note) };
        Object.assign(results[stage]?.answers ?? {}, { [String(data.name)]: answer });
      }
    }
    const { stage, first: entry } = FLOWS[task.flow];
    const kept = Object.entries(results).filter(([name]) => [stage, entry].includes(name));
    const dir = FLOWS[from.flow].space ? join(this.store, "space") : null;
    const expected = { chain: task.chain, dir, last, results: Object.fromEntries(kept) };
    assert.deepEqual(begun?.data.inherited, expected);
  }

  async finish() {
    const { api } = this.host();
    await this.verifyAll();
    const whole = await this.replay(null, 0, this.live.length);
    assert.deepEqual(whole, this.live, "the home feed replays what it delivered live");
    for (const task of this.model.tasks.filter(({ status }) => status !== "waiting")) {
      // A watch of an ended task yields its terminal event and every remark after it, then closes.
      const closing = [];
      for await (const event of api.watch(task.id, Number(task.end) - 1)) closing.push(event.type);
      const remarks = task.events.slice(Number(task.end)).map(([type]) => type);
      assert.deepEqual(closing, [task.status, ...remarks], "watch closes after the end");
      assert.ok(remarks.every((type) => type === "annotated"));
      // A watcher that reconnects after the terminal event has nothing to wait for.
      const late = api.watch(task.id, task.events.length).next();
      const waiting = turns(20).then(() => ({ done: false }));
      assert.equal((await Promise.race([late, waiting])).done, true, "a late watcher closes too");
    }
    for (const task of this.model.tasks) this.inherited(task);
    const work = readLog(join(this.store, "work.log"));
    assert.equal(new Set(work).size, work.length, "no effect did its work twice");
    const calls = readLog(join(this.store, "calls.log"));
    for (const call of firstInputs(calls, this.live)) this.continued(call);
    await api.close();
  }
}

await test("the host matches the model over generated command sequences and restarts", async () => {
  const base = await scratch();
  const dirs = {
    gated: await factory(base, FACTORIES.gated),
    checked: await factory(base, FACTORIES.checked),
  };
  const seen = { refused: new Set(), ended: new Set(), reached: new Set() };
  const every = ["answer", "conflict", "forbidden", "invalid", "missing"];
  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { minLength: 5, maxLength: 30 }), async (ops) => {
      const home = new Home(await mkdtemp(join(base, "run-")), dirs);
      await home.open();
      try {
        for (const op of ops) await home.act(op);
        await home.finish();
      } finally {
        await home.api?.close();
      }
      for (const task of home.model.tasks) {
        seen.ended.add(task.status);
        if (task.from !== null) seen.reached.add(`continued ${task.from.status}`);
        if (task.from?.from) seen.reached.add("chain of three");
        if (task.events[0]?.[1].stage) seen.reached.add("entered at a stage");
        if (task.end !== null && task.end < task.events.length)
          seen.reached.add("remark after the end");
        if (task.events.some(([type]) => type === "annotated")) seen.reached.add("remark");
      }
      for (const code of home.refused) seen.refused.add(code);
    }),
    { ...settings(150), examples: [[EVERY_CASE]] },
  );
  assert.deepEqual([...seen.refused].toSorted(), every);
  assert.deepEqual([...seen.ended].toSorted(), ["cancelled", "completed", "waiting"]);
  assert.deepEqual([...seen.reached].toSorted(), [
    "chain of three",
    "continued cancelled",
    "continued completed",
    "entered at a stage",
    "remark",
    "remark after the end",
  ]);
});
