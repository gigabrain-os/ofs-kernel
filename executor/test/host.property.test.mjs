// Properties of the host over generated command sequences (API.md), held against a small model:
// two factories whose every step is known in advance, a table of keys, and the order API 1 gives
// the refusals. The host is closed and opened again at drawn points, also right after a command.
import { strict as assert } from "node:assert";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import * as fc from "fast-check";
import { open } from "../src/host/index.mjs";
import { durable, readLog } from "./durable.mjs";
import { settings } from "./property.mjs";
import { FACTORIES, factory, refusal, scratch, turns } from "./support.mjs";

const TURN = ["requested", "returned"];
const VISIT = ["routed", "entered", ...TURN];
// What each factory records from one pause to the next. `step` is the visits one round takes.
const FLOWS = {
  gated: { stage: "draft", step: 1, space: false, round: [...VISIT, "gate.opened"] },
  checked: {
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
    { weight: 2, arbitrary: fc.constant("repeat") },
    { weight: 1, arbitrary: fc.constantFrom("cancel", "reopen", "malformed", "lost") },
  ),
  flow: fc.constantFrom("gated", "checked"),
  task: fc.nat(7),
  key: fc.option(fc.nat(7), { nil: null }),
  word: fc.constantFrom("go", "redo", "redo", "redo", "nope", "go | redo", "Go"),
  gate: fc.constantFrom("open", "open", "open", "open", "stale", "none"),
  by: fc.constantFrom(undefined, undefined, "user:ana", "factory:shop"),
  note: fc.constantFrom(undefined, undefined, "Shorter.", ""),
  authority: fc.constantFrom("human", "human", "human", "human", "other", "none", "earlier"),
  reopen: fc.constantFrom(false, false, false, true),
  cursor: fc.nat(40),
});

/** @param {JsonObject} command @returns {string} */
function contentOf(command) {
  return JSON.stringify({ ...command, note: command.note ?? null, by: command.by ?? null });
}

/** @param {JsonObject} object @returns {JsonObject} */
function given(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/** What the packet says the home holds after the commands sent so far. */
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
    if (!["start", "answer", "cancel"].includes(String(kind))) return { refusal: "invalid" };
    if (typeof command.request !== "string" && kind === "start") return { refusal: "invalid" };
    for (const field of ["by", "note"]) {
      if (command[field] !== undefined && typeof command[field] !== "string") {
        return { refusal: "invalid" };
      }
    }
    if (kind !== "start" && !authorised) return { refusal: "forbidden" };
    const earlier = this.keys.get(String(key));
    if (earlier !== undefined) {
      if (earlier.content !== contentOf(command)) return { refusal: "conflict" };
      return { task: earlier.task, repeat: true };
    }
    if (kind === "start") return { task: null, repeat: false };
    const task = this.tasks.find((known) => known.id === id);
    if (task === undefined) return { refusal: "missing" };
    if (task.status !== "waiting") return { refusal: "conflict" };
    if (kind === "cancel") return { task, repeat: false };
    if (gate !== task.gate) return { refusal: "conflict" };
    return text === "go" || text === "redo" ? { task, repeat: false } : { refusal: "answer" };
  }

  /** @param {ModelTask} task @param {string[]} types @param {JsonObject} first */
  record(task, types, first) {
    for (const [index, type] of types.entries()) task.events.push([type, index === 0 ? first : {}]);
  }

  /** @param {ModelTask} task */
  pause(task) {
    task.visit += FLOWS[task.flow].step;
    task.gate = `${task.id}.v${task.visit}.g0`;
    this.record(task, FLOWS[task.flow].round, {});
  }

  /** @param {JsonObject} command @param {string} id @param {FlowName} flow @param {string} dir @returns {ModelTask} */
  start(command, id, flow, dir) {
    /** @type {ModelTask} */
    const task = { id, flow, status: "waiting", visit: 0, gate: null, output: null, events: [] };
    const by = command.by ?? null;
    this.record(task, ["started"], { factory: dir, request: command.request, by });
    if (FLOWS[flow].space) this.record(task, ["requested", "prepared"], {});
    this.pause(task);
    this.tasks.push(task);
    return task;
  }

  /** @param {JsonObject} command @param {ModelTask} task */
  apply(command, task) {
    const by = command.by ?? null;
    const { gate } = task;
    task.gate = null;
    if (command.kind === "cancel") {
      task.status = "cancelled";
      this.record(task, ["cancelled"], { by });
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
    } else {
      this.record(task, REDO, answer);
      this.pause(task);
    }
  }

  /** @param {ModelTask} task @param {string} space */
  snapshot(task, space) {
    const { id, status, gate, output, flow } = task;
    return given({
      id,
      status,
      seq: task.events.length,
      stage: FLOWS[flow].stage,
      dir: FLOWS[flow].space ? space : undefined,
      gate: gate === null ? undefined : { id: gate, ...GATE },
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
    assert.deepEqual(snapshot, this.model.snapshot(task, join(this.store, "space")));
    assert.equal(error?.code, task.status === "failed" ? "limit" : undefined);
    const events = this.live.filter((event) => event.id === task.id);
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
    if (op.op === "start") {
      return { kind: "start", key, dir: this.dirs[op.flow], request: op.word, ...sender };
    }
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
    const task = model.tasks[op.task % Math.max(model.tasks.length, 1)];
    const id = task?.id ?? "nobody";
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

  async finish() {
    const { api } = this.host();
    await this.verifyAll();
    const whole = await this.replay(null, 0, this.live.length);
    assert.deepEqual(whole, this.live, "the home feed replays what it delivered live");
    for (const task of this.model.tasks.filter(({ status }) => status !== "waiting")) {
      const closing = api.watch(task.id, task.events.length - 1);
      assert.equal((await closing.next()).value?.type, task.status);
      assert.equal((await closing.next()).done, true, "watch closes after the terminal event");
      // A watcher that reconnects after the terminal event has nothing to wait for.
      const late = api.watch(task.id, task.events.length).next();
      const waiting = turns(20).then(() => ({ done: false }));
      assert.equal((await Promise.race([late, waiting])).done, true, "a late watcher closes too");
    }
    const work = readLog(join(this.store, "work.log"));
    assert.equal(new Set(work).size, work.length, "no effect did its work twice");
    /** @type {Map<unknown, unknown>} */
    const inputs = new Map();
    for (const call of readLog(join(this.store, "calls.log"))) {
      assert.deepEqual(call, inputs.get(call.effect) ?? call, "a repeated call has the same input");
      inputs.set(call.effect, call);
    }
    await api.close();
  }
}

// A host that never delivers an expected event would wait forever; the limit makes that a failure.
const LIMIT = { timeout: 120_000 };

await test(
  "the host matches the model over generated command sequences and restarts",
  LIMIT,
  async (t) => {
    const base = await scratch(t);
    const dirs = {
      gated: await factory(base, FACTORIES.gated),
      checked: await factory(base, FACTORIES.checked),
    };
    const seen = { refused: new Set(), ended: new Set() };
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
        for (const task of home.model.tasks) seen.ended.add(task.status);
        for (const code of home.refused) seen.refused.add(code);
      }),
      settings(150),
    );
    assert.deepEqual([...seen.refused].toSorted(), every);
    assert.deepEqual([...seen.ended].toSorted(), ["cancelled", "completed", "waiting"]);
  },
);
