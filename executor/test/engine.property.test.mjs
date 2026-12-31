// Properties of the reducer over generated plans and input sequences (BUILD.md 2 to 5).
// The walk below follows the records of each accepted input and holds every one of them to the
// plan: it is a checker of what the reducer emitted, and decides nothing itself.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as fc from "fast-check";
import { reduce } from "../src/engine/reduce.mjs";
import { settings } from "./property.mjs";
import { inheritedFrom } from "./support.mjs";

const ID = "t";
const NAMES = ["alpha", "beta", "gamma", "delta"];
const GATES = ["first", "second", "third"];
const FINAL = ["completed", "failed", "cancelled"];
const LAST_VISIT = 32;

const condition = fc.constantFrom("It holds.", "It is ready.", "More is needed.");
// The lines an edge may name, and texts that have one of them as their first line or do not.
const line = fc.constantFrom("one", "two");
const saying = fc.constantFrom("one", "one\r\nand more", "two ", " two", "three", "");
const guidance = fc.option(fc.constantFrom("Some text.", "A list."), { nil: null });

/** @param {string[]} targets @param {boolean} conditional @returns {fc.Arbitrary<Stage>} */
function stageArb(targets, conditional) {
  const words = conditional ? ["go", "go | redo", "keep | drop | hold"] : ["go"];
  const gate = fc.record({
    prompt: fc.constantFrom("Good?", "Sure?"),
    when: fc.option(condition, { nil: null }),
    outputs: fc.constantFrom(...words),
  });
  const edge = { stage: fc.constantFrom(...targets), when: condition, says: line };
  const to = conditional
    ? fc.array(fc.record(edge, { requiredKeys: ["stage", "when"] }), {
        minLength: 1,
        maxLength: 4,
      })
    : fc.constantFrom(...targets).map((stage) => [{ stage, when: null }]);
  return fc.record(
    {
      worker: fc.constantFrom("lead", "hand"),
      prompt: fc.constantFrom("Do it.", "Look at it."),
      inputs: guidance,
      outputs: guidance,
      before: fc.constant("notes"),
      after: fc.constant("tests"),
      contextWindow: fc.constant(/** @type {const} */ ("own")),
      folder: fc.constant(/** @type {const} */ ("own")),
      gates: fc
        .array(gate, { maxLength: 3 })
        .map((gates) => gates.map((entry, index) => ({ name: GATES[index] ?? "", ...entry }))),
      to,
    },
    { requiredKeys: ["worker", "prompt", "inputs", "outputs", "gates", "to"] },
  );
}

/** @param {Plan} plan @returns {boolean} */
function reachesEnd(plan) {
  const seen = new Set();
  const open = plan.start.map((edge) => edge.stage);
  for (let name = open.pop(); name !== undefined; name = open.pop()) {
    if (name === "end") return true;
    if (seen.has(name)) continue;
    seen.add(name);
    open.push(...(plan.stages[name]?.to ?? []).map((edge) => edge.stage));
  }
  return false;
}

/** @type {fc.Arbitrary<Plan>} */
const planArb = fc
  .integer({ min: 1, max: NAMES.length })
  .chain((count) => {
    const names = NAMES.slice(0, count);
    const stage = fc.boolean().chain((conditional) => stageArb([...names, "end"], conditional));
    const start = fc.oneof(
      fc.constantFrom(...names).map((name) => [{ stage: name, when: null }]),
      fc.array(fc.record({ stage: fc.constantFrom(...names), when: condition }), {
        minLength: 1,
        maxLength: 2,
      }),
    );
    return fc.record({
      worker: fc.constant("lead"),
      workspace: fc.boolean(),
      start,
      stages: fc.record(Object.fromEntries(names.map((name) => [name, stage]))),
    });
  })
  .filter(reachesEnd);

const move = fc.oneof(
  { weight: 12, arbitrary: fc.constant("settle") },
  { weight: 1, arbitrary: fc.constantFrom("stale", "repeat", "restart", "badword", "stalegate") },
  { weight: 2, arbitrary: fc.constant("remark") },
  { weight: 1, arbitrary: fc.constant("hold") },
);
const choiceArb = fc.record({
  move,
  yes: fc.boolean(),
  pick: fc.nat(5),
  text: saying,
});
const scriptArb = fc.record({
  // The rule its sessions follow, none in a task begun before workers shared one.
  window: fc.constantFrom(undefined, /** @type {ContextWindow} */ ("worker"), "stage"),
  // What a judge says: as drawn, always the same, or whatever keeps the task away from end.
  judge: fc.constantFrom("drawn", "drawn", "yes", "no", "loop"),
  cancelAt: fc.oneof(fc.constant(null), fc.constant(null), fc.nat(60)),
  failAt: fc.oneof(fc.constant(null), fc.constant(null), fc.nat(60)),
  // Long enough for a loop to use all 32 visits.
  choices: fc.array(choiceArb, { minLength: 300, maxLength: 300 }),
});

// A stage with a step after its worker that ends or goes round again, as the judge says.
/** @type {Plan} */
const ROUND = {
  worker: "lead",
  workspace: false,
  start: [{ stage: "alpha", when: null }],
  stages: {
    alpha: {
      worker: "lead",
      prompt: "Do it.",
      inputs: null,
      outputs: null,
      after: "tests",
      gates: [],
      to: [
        { stage: "end", when: "It holds." },
        { stage: "alpha", when: "More is needed." },
      ],
    },
  },
};

// A script whose judge says yes and whose every choice is this one, except where it says else.
/** @param {Partial<Script>} given @param {(index: number) => Partial<Choice>} [at] @returns {Script} */
function scripted(given, at = () => ({})) {
  const choice = { move: "settle", yes: true, pick: 1, text: "one" };
  const choices = Array.from({ length: 300 }, (_, index) => ({ ...choice, ...at(index) }));
  return { window: "worker", judge: "yes", cancelAt: null, failAt: null, choices, ...given };
}

// One script for each way ROUND can end.
/** @type {[Plan, Script][]} */
const EVERY_END = [
  [ROUND, scripted({})],
  [ROUND, scripted({ cancelAt: 0 })],
  [ROUND, scripted({ failAt: 0 })],
  [ROUND, scripted({ judge: "no" })],
  [ROUND, scripted({ judge: "loop" })],
];

// ROUND ends after three calls; there is one remark before them and the rest follow the end.
const REMARKED = scripted({}, (index) => ({ move: index > 0 && index < 4 ? "settle" : "remark" }));

/** @param {TaskState | null} state @param {ContextWindow} [contextWindow] @returns {EngineInput} */
function started(state, contextWindow) {
  const data = { factory: "/f", request: "r", by: state === null ? null : "user:again" };
  return { type: "started", id: ID, data: contextWindow ? { ...data, contextWindow } : data };
}

/** @param {string} gate @param {unknown} text @param {string | null} note @returns {EngineInput} */
function answered(gate, text, note) {
  return { type: "gate.answered", data: { gate, text, note, by: null } };
}

// The input that settles what the task waits for: the result of its call, or a declared word.
/** @param {Plan} plan @param {Step} step @param {Choice} choice @param {string} judge @returns {EngineInput} */
function settling(plan, step, choice, judge) {
  const { request, state } = step;
  if (request === null) {
    if (state.gate === null) {
      return { type: state.paused ? "resumed" : "cancelled", data: { by: null } };
    }
    const words = state.gate.outputs.split(" | ");
    const note = choice.yes ? choice.text : null;
    return answered(state.gate.id, words[choice.pick % words.length], note);
  }
  const { effect, kind } = request;
  if (kind === "workspace") return { type: "prepared", data: { effect, dir: `/w/${choice.text}` } };
  if (kind !== "judge") return { type: "returned", data: { effect, text: choice.text } };
  const away = state.phase === "edge" && edgesFrom(plan, state.stage)[state.index]?.stage !== "end";
  const yes = judge === "drawn" ? choice.yes : judge === "loop" ? away : judge === "yes";
  return { type: "returned", data: { effect, yes } };
}

/** @param {Step} step @param {Choice} choice @param {EngineInput | null} last @returns {EngineInput} */
function disturbing(step, choice, last) {
  const { state } = step;
  if (choice.move === "remark") {
    const data = choice.yes ? { text: choice.text, on: [choice.pick] } : {};
    return {
      type: "annotated",
      data: { type: choice.text, data, by: choice.pick > 0 ? "user:ana" : null },
    };
  }
  if (choice.move === "hold") {
    // Paused twice, resumed twice, or the late result of the call the pause aborted.
    if (state.paused && state.effect !== null && !choice.yes) {
      return { type: "returned", data: { effect: state.effect, text: choice.text, yes: true } };
    }
    return { type: choice.pick > 0 === state.paused ? "resumed" : "paused", data: { by: null } };
  }
  if (choice.move === "restart") return started(state);
  if (choice.move === "repeat") return last ?? started(state);
  if (choice.move === "stale") {
    const apart = choice.yes ? choice.pick + 1 : -choice.pick - 1;
    const effect = `${ID}.${state.effects + apart}`;
    return { type: "returned", data: { effect, text: choice.text, yes: choice.yes } };
  }
  if (choice.move === "stalegate") {
    return answered(`${ID}.v${state.visit - 1}.g${choice.pick}`, "go", null);
  }
  const undeclared = ["nope", state.gate?.outputs ?? "", "go ", "", 7, null, ["go"]];
  return answered(state.gate?.id ?? "none", undeclared[choice.pick], null);
}

// What the packet says about an input in this state: null when it is taken, else the refusal.
/** @param {Step} step @param {EngineInput} input @returns {string | null} */
function refusalOf(step, input) {
  const { state, request } = step;
  // A remark is taken in every status, also after the task has ended.
  if (input.type === "annotated") return null;
  if (FINAL.includes(state.status) || input.type === "started") return "conflict";
  if (input.type === "cancelled") return null;
  if (input.type === "paused") return state.paused ? "conflict" : null;
  if (input.type === "resumed") return state.paused ? null : "conflict";
  if (input.type === "gate.answered") {
    if (state.gate === null || state.gate.id !== input.data.gate) return "conflict";
    const declared = state.gate.outputs.split(" | ");
    return declared.some((word) => word === input.data.text) ? null : "answer";
  }
  return request !== null && request.effect === input.data.effect ? null : "conflict";
}

// What a value is after it was written to the journal and read back.
/** @template T @param {T} value @returns {T} */
function persisted(value) {
  return JSON.parse(JSON.stringify(value));
}

/** @param {Plan} plan @param {string | null} stage @returns {Edge[]} */
function edgesFrom(plan, stage) {
  return stage === null ? plan.start : (plan.stages[stage]?.to ?? []);
}

// What a list of edges comes to when its stage left this text and the judge has said these words
// so far: the edge that is taken, the edge that is asked about next, or neither.
/** @param {Edge[]} edges @param {string} left @param {boolean[]} judged @returns {{ take?: number, ask?: number }} */
function wayOut(edges, left, judged) {
  const first = left.replace(/\n[^]*$/, "").replace(/\s+$/, "");
  const answers = [...judged];
  for (const [index, { when, says }] of edges.entries()) {
    if (says !== undefined) {
      if (says === first) return { take: index };
    } else if (when === null) return { take: index };
    else if (answers.length === 0) return { ask: index };
    else if (answers.shift()) return { take: index };
  }
  return {};
}

/** Where the walk stands inside one visit. */
function freshVisit() {
  const [text, prepared] = [/** @type {unknown} */ (undefined), /** @type {unknown} */ (undefined)];
  const judged = /** @type {boolean[]} */ ([]);
  return { gate: 0, opened: false, worked: false, text, prepared, judged };
}

/** Follows the records of a task and holds each one to the plan. */
class Walk {
  /** @param {Plan} plan @param {ContextWindow} [window] */
  constructor(plan, window) {
    this.plan = plan;
    this.window = window;
    this.effects = 0;
    this.visit = 0;
    /** @type {string | null} */
    this.stage = null;
    this.at = freshVisit();
    /** @type {StageResult | undefined} What the last finished visit left. */
    this.last = undefined;
    /** @type {string | null} */
    this.heading = null;
    this.gateIds = new Set();
    /** @type {string | null} */
    this.end = null;
    /** @type {Record<string, unknown>} The last request issued. */
    this.asked = {};
    /** @type {Record<string, StageResult>} The latest finished result of each stage. */
    this.results = {};
  }

  // Where a worker works at a leaf of this plan, or judges when none is named.
  /** @param {string} [stage] @returns {string} */
  session(stage) {
    const leaf = this.plan.stages[stage ?? ""];
    const worker = leaf?.worker ?? this.plan.worker;
    if ([leaf?.contextWindow, leaf?.folder].includes("own")) return `${ID}/${stage}`;
    if (this.window === "worker") return `${ID}/worker/${worker}`;
    return `${ID}/${worker === this.plan.worker ? "foreman" : stage}`;
  }

  get gates() {
    return this.stage === null ? [] : (this.plan.stages[this.stage]?.gates ?? []);
  }

  /** @param {EngineInput} input @param {WorkRequest | null} pending @param {Step} step */
  take(input, pending, step) {
    const { records } = step;
    assert.equal(records[0]?.type, input.type, "the first record is the input itself");
    if (input.type === "annotated") {
      // The one event that may follow the end: the remark with where the task was, nothing else.
      const where = { stage: this.stage, visit: this.stage === null ? null : this.visit };
      assert.deepEqual(records, [{ type: "annotated", data: { ...input.data, ...where } }]);
      return;
    }
    if (input.type === "paused") assert.deepEqual(records, [input], "a pause does nothing else");
    if (step.state.paused) assert.equal(records.length, 1, "nothing follows while it is paused");
    const issued = records.filter((record) => record.type === "requested");
    assert.ok(issued.length <= 1, "one input issues at most one request");
    for (const [index, record] of records.entries()) {
      assert.equal(this.end, null, `nothing is recorded after ${this.end}`);
      const settles = index === 0 && ["prepared", "returned", "failed"].includes(record.type);
      if (settles) this.settled(record, pending);
      else this.emitted(record, index === records.length - 1);
    }
  }

  /** @param {EngineRecord} record @param {WorkRequest | null} pending */
  settled({ type, data }, pending) {
    assert.ok(pending, "a result settles an outstanding call");
    const { effect, kind, stage, visit } = pending;
    assert.deepEqual(
      [data.effect, data.kind, data.stage, data.visit],
      [effect, kind, stage, visit],
    );
    if (type === "failed") this.end = "failed";
    else if (kind === "workspace") assert.equal(type, "prepared");
    else if (kind === "work") this.at.text = data.text;
    else if (kind === "before") this.at.prepared = data.text;
    else if (kind === "after") this.finishWork({ added: String(data.text) });
    else if (this.asked.on === "gate") {
      if (data.yes === true) this.at.opened = true;
      else this.at.gate += 1;
    } else this.at.judged.push(data.yes === true);
    // A work call that failed has finished no work: only a returned turn can.
    const returned = type === "returned" && kind === "work";
    if (returned && this.plan.stages[stage]?.after === undefined) this.finishWork({});
  }

  // Work is finished when the turn has returned and the step after it, if any, too. Its result
  // starts anew: neither the answers nor what was added on an earlier visit carry over.
  /** @param {{ added?: string }} added */
  finishWork(added) {
    this.at.worked = true;
    assert.ok(this.stage !== null, "work is done at a stage");
    this.last = { visit: this.visit, text: String(this.at.text), ...added, answers: {} };
    this.results[this.stage] = this.last;
  }

  // Where the edges of this place lead by what was said of them so far.
  way() {
    const { text = "", added = text } = this.last ?? {};
    return wayOut(edgesFrom(this.plan, this.stage), added, this.at.judged);
  }

  /** @param {EngineRecord} record @param {boolean} last */
  emitted(record, last) {
    const { type, data } = record;
    if (type === "requested") {
      assert.ok(last, "a request is the last record of its input");
      this.requested(data);
    } else if (type === "gate.opened") {
      assert.ok(last, "nothing follows an opened gate");
      this.opened(data);
    } else if (type === "gate.answered") this.answered(data);
    else if (type === "routed") this.routed(data);
    else if (type === "entered") this.entered(data);
    else if (type === "failed") this.failed(data);
    else if (type === "completed") {
      assert.equal(this.heading, "end", "a task completes only by an edge to end");
      const { text, added } = this.last ?? {};
      const left = { output: text, ...(added !== undefined && { added }) };
      assert.deepEqual(data, left, "end returns what the last finished visit left");
      this.end = "completed";
    } else if (type === "cancelled") this.end = "cancelled";
    else assert.ok(["started", "paused", "resumed"].includes(type), type);
  }

  /** @param {Record<string, unknown>} data */
  requested(data) {
    this.effects += 1;
    assert.equal(data.effect, `${ID}.${this.effects}`, "effect IDs follow one another");
    assert.deepEqual([data.stage, data.visit], [this.stage ?? "start", this.visit]);
    this.asked = data;
    const stage = this.stage === null ? undefined : this.plan.stages[this.stage];
    if (data.kind === "workspace") {
      assert.ok(this.plan.workspace && this.effects === 1, "the workspace comes first, once");
    } else if (data.kind === "before") {
      assert.deepEqual(this.at, freshVisit(), "a step before the worker opens the visit");
      assert.ok(stage?.before !== undefined, "the stage names it");
      assert.equal(data.before, stage.before);
    } else if (data.kind === "work") {
      const { prepared } = this.at;
      assert.deepEqual(this.at, { ...freshVisit(), prepared }, "else work opens the visit");
      assert.equal(typeof prepared, stage?.before === undefined ? "undefined" : "string");
    } else if (data.kind === "after") {
      assert.ok(typeof this.at.text === "string" && !this.at.worked, "the turn has returned");
      assert.ok(stage?.after !== undefined, "the stage names it");
      assert.equal(data.after, stage.after);
    } else if (data.on === "gate") {
      assert.ok(this.at.worked && !this.at.opened, "gates follow finished work");
      assert.equal(data.index, this.at.gate, "gates are visited in source order");
      assert.notEqual(this.gates[this.at.gate]?.when, null, "only a conditional gate is judged");
    } else {
      assert.ok(this.passedGates(), "no condition is asked past an open gate");
      assert.deepEqual(
        this.way(),
        { ask: data.index },
        "asked in order, up to the first that holds",
      );
    }
  }

  passedGates() {
    const done = this.stage === null || this.at.worked;
    return done && !this.at.opened && this.at.gate === this.gates.length;
  }

  /** @param {Record<string, unknown>} data */
  opened(data) {
    const gate = this.gates[this.at.gate];
    assert.ok(gate && this.at.worked, "a gate opens on finished work, in source order");
    assert.ok(gate.when === null || this.at.opened, "a conditional gate opens on a true judgment");
    const { name, prompt, outputs } = gate;
    const id = `${ID}.v${this.visit}.g${this.at.gate}`;
    const context = { stage: this.stage, visit: this.visit };
    assert.deepEqual(data, { gate: id, name, prompt, outputs, ...context });
    assert.ok(!this.gateIds.has(id), "a gate occurrence has its own ID");
    this.gateIds.add(id);
    this.at.opened = true;
  }

  /** @param {Record<string, unknown>} data */
  answered(data) {
    assert.ok(this.at.opened, "an answer needs an open gate");
    assert.equal(data.name, this.gates[this.at.gate]?.name);
    assert.deepEqual([data.stage, data.visit], [this.stage, this.visit]);
    const result = this.results[this.stage ?? ""];
    assert.ok(result && typeof data.text === "string" && typeof data.name === "string");
    result.answers[data.name] = { text: data.text, note: /** @type {string | null} */ (data.note) };
    this.at.opened = false;
    this.at.gate += 1;
  }

  /** @param {Record<string, unknown>} data */
  routed(data) {
    assert.ok(this.passedGates(), "no transition passes an open gate");
    const { take = -1 } = this.way();
    const edge = edgesFrom(this.plan, this.stage)[take];
    assert.ok(edge, "a transition follows a declared edge that holds");
    const { stage: to, says } = edge;
    const way = { from: this.stage ?? "start", to, edge: take, visit: this.visit };
    assert.deepEqual(data, says === undefined ? way : { ...way, says });
    this.heading = edge.stage;
  }

  /** @param {Record<string, unknown>} data */
  entered(data) {
    this.visit += 1;
    assert.ok(this.visit <= LAST_VISIT, "no task reaches visit 33");
    const stage = this.heading ?? "";
    const worker = this.plan.stages[stage]?.worker;
    assert.deepEqual(data, { stage, visit: this.visit, worker, session: this.session(stage) });
    this.stage = stage;
    this.heading = null;
    this.at = freshVisit();
  }

  /** @param {Record<string, unknown>} data */
  failed(data) {
    const { code } = /** @type {FaultData} */ (data.error);
    if (code === "limit") {
      assert.ok(this.visit === LAST_VISIT && this.heading !== null && this.heading !== "end");
    } else {
      assert.equal(code, "worker");
      assert.ok(this.passedGates(), "no match is found only after the gates");
      assert.deepEqual(this.way(), {}, "no match means that no edge holds and none is left to ask");
    }
    this.end = "failed";
  }
}

// What a step says about the task, whatever led to it.
/** @param {Step} step @param {Walk} walk */
function invariants({ state, request }, walk) {
  const asked = state.paused ? null : state.effect;
  assert.equal(request?.effect ?? null, asked, "the request is the one outstanding effect");
  assert.equal(state.status === "waiting", state.gate !== null, "waiting means an open gate");
  const goes = state.status === "running" && !state.paused;
  assert.equal(goes, request !== null, "a running task has its one call unless it is paused");
  assert.ok(!state.paused || !FINAL.includes(state.status), "a task that ended is not paused");
  assert.ok(state.visit <= LAST_VISIT);
  assert.deepEqual(state.results, walk.results, "the latest result of each finished stage");
  if (request === null) return;
  assert.equal(request.effect, `${ID}.${walk.effects}`);
  assert.ok(!("folder" in request), "which calls are told of a folder is not the reducer's to say");
  if (request.kind === "workspace") return;
  const last = state.last === null ? undefined : state.results[state.last];
  assert.deepEqual(last, walk.last);
  assert.deepEqual(
    [request.previous, request.added, request.answers],
    [last?.text ?? null, last?.added, last?.answers ?? {}],
    "a call sees the last finished result, what was added to it and the answers given on it",
  );
  assert.equal("added" in request, last?.added !== undefined, "added is left out, never empty");
  const given = "prepared" in request ? request.prepared : undefined;
  assert.equal(given, request.kind === "work" ? walk.at.prepared : undefined);
  const finished = "text" in request ? request.text : undefined;
  assert.equal(finished, request.kind === "after" ? walk.at.text : undefined);
  if (request.kind !== "work" && request.kind !== "judge") return;
  const stage = request.kind === "work" ? walk.plan.stages[request.stage] : undefined;
  const worker = stage?.worker ?? walk.plan.worker;
  const session = walk.session(request.kind === "work" ? request.stage : undefined);
  assert.deepEqual([request.worker, request.session], [worker, session]);
}

/** @param {Plan} plan @param {EngineInput[]} inputs @returns {Step} */
function fold(plan, inputs) {
  /** @type {Step | undefined} */
  let step;
  for (const input of inputs) step = reduce(plan, step?.state ?? null, input);
  assert.ok(step);
  return step;
}

// The journal's way back: a record the reducer did not announce is the next input.
/** @param {Plan} plan @param {EngineRecord[]} records @returns {Step} */
function foldRecords(plan, records) {
  /** @type {Step | undefined} */
  let step;
  let expected = 0;
  for (const { type, data } of records) {
    if (expected === 0) {
      const input = /** @type {EngineInput} */ (persisted({ type, id: ID, data }));
      step = reduce(plan, step?.state ?? null, input);
      expected = step.records.length;
    }
    expected -= 1;
  }
  assert.ok(step);
  return step;
}

// The input a script draws at one place of a run: what settles the task, or what disturbs it.
/** @param {Plan} plan @param {Step} step @param {Script} script @param {number} index @param {EngineInput | null} last @returns {EngineInput} */
function drawn(plan, step, script, index, last) {
  const choice = /** @type {Choice} */ (script.choices[index]);
  if (index === script.failAt && step.request !== null) {
    const error = { code: /** @type {const} */ ("timeout"), message: "m", next: "n" };
    return { type: "failed", data: { effect: step.request.effect, error } };
  }
  if (index === script.cancelAt) return { type: "cancelled", data: { by: "user:ana" } };
  if (choice.move === "settle") return settling(plan, step, choice, script.judge);
  return disturbing(step, choice, last);
}

// The same run without the checker: the inputs the packet takes, and the records they left.
/** @param {Plan} plan @param {Script} script @returns {{ step: Step, records: EngineRecord[] }} */
function play(plan, script) {
  let step = reduce(plan, null, started(null, script.window));
  const records = [...step.records];
  for (const index of script.choices.keys()) {
    const input = drawn(plan, step, script, index, null);
    if (refusalOf(step, input) !== null) continue;
    step = reduce(plan, step.state, input);
    records.push(...step.records);
  }
  return { step, records };
}

/** @param {Plan} plan @param {Script} script @returns {Step} */
function run(plan, script) {
  const walk = new Walk(plan, script.window);
  const first = started(null, script.window);
  /** @type {EngineInput[]} */
  const taken = [first];
  let step = reduce(plan, null, first);
  walk.take(first, null, step);
  invariants(step, walk);
  const records = [...step.records];
  for (const index of script.choices.keys()) {
    const input = drawn(plan, step, script, index, taken.at(-1) ?? null);
    const before = persisted(step.state);
    const refusal = refusalOf(step, input);
    if (refusal !== null) {
      assert.throws(() => reduce(plan, step.state, input), { code: refusal });
      assert.deepEqual(step.state, before, "a refusal leaves the state unchanged");
      continue;
    }
    const next = reduce(plan, step.state, input);
    assert.deepEqual(step.state, before, "the reducer does not write into the state it is given");
    if (input.type === "annotated") {
      assert.deepEqual(
        [next.state, next.request],
        [before, step.request],
        "a remark changes nothing",
      );
    }
    assert.deepEqual(reduce(plan, before, persisted(input)), next, "the reducer is deterministic");
    walk.take(input, step.request, next);
    invariants(next, walk);
    taken.push(input);
    records.push(...next.records);
    step = next;
  }
  assert.equal(FINAL.includes(step.state.status) ? step.state.status : null, walk.end);
  const { state, request } = step;
  const replayed = fold(plan, taken);
  assert.deepEqual([replayed.state, replayed.request], [state, request], "inputs replay");
  const reread = foldRecords(plan, records);
  assert.deepEqual([reread.state, reread.request], [state, request], "records replay");
  return step;
}

await test("the reducer keeps its properties over generated plans and input sequences", async () => {
  /** @type {Record<string, number>} */
  const ends = {};
  await fc.assert(
    fc.property(planArb, scriptArb, (plan, script) => {
      const { state } = run(plan, script);
      const end = state.status === "failed" ? `failed:${state.error?.code}` : state.status;
      ends[end] = (ends[end] ?? 0) + 1;
    }),
    { ...settings(600), examples: EVERY_END },
  );
  // The runs reach every way a task can end, by EVERY_END under any seed; a run may also stop while it is open.
  const every = ["cancelled", "completed", "failed:limit", "failed:timeout"];
  for (const end of [...every, "failed:worker"]) assert.ok(ends[end], JSON.stringify(ends));
});

await test("a journal replayed without its annotated events ends in the same task state", async () => {
  let remarks = 0;
  let afterEnd = 0;
  await fc.assert(
    fc.property(planArb, scriptArb, (plan, script) => {
      const { step, records } = play(plan, script);
      const bare = records.filter((record) => record.type !== "annotated");
      remarks += records.length - bare.length;
      const end = records.findIndex((record) => FINAL.includes(record.type));
      if (end >= 0 && end < records.length - 1) afterEnd += 1;
      const reread = foldRecords(plan, bare);
      assert.deepEqual([reread.state, reread.request], [step.state, step.request]);
    }),
    { ...settings(200), examples: [[ROUND, REMARKED]] },
  );
  assert.ok(remarks > 0 && afterEnd > 0, "remarks were drawn, some after the end of a task");
});

await test("a task that was paused and resumed at any places does what it does without", async () => {
  let pauses = 0;
  let answers = 0;
  await fc.assert(
    fc.property(planArb, scriptArb, (plan, drawnScript) => {
      const { step, records } = play(plan, { ...drawnScript, cancelAt: null });
      const by = { by: null };
      const last = step.state.paused
        ? reduce(plan, step.state, { type: "resumed", data: by })
        : step;
      if (last !== step) records.push(...last.records);
      for (const [index, { type }] of records.entries()) {
        if (type === "paused") pauses += 1;
        if (type === "gate.answered" && records[index + 1]?.type === "resumed") answers += 1;
      }
      const aside = ["paused", "resumed", "annotated"];
      const bare = records.filter((record) => !aside.includes(record.type));
      /** @type {EngineRecord[]} */
      const again = [];
      /** @type {Step | undefined} */
      let plain;
      while (again.length < bare.length) {
        const input = /** @type {EngineInput} */ ({ id: ID, ...bare[again.length] });
        plain = reduce(plan, plain?.state ?? null, input);
        again.push(...plain.records);
      }
      assert.deepEqual(again, bare);
      assert.deepEqual([plain?.state, plain?.request], [last.state, last.request]);
    }),
    settings(200),
  );
  assert.ok(pauses > 0 && answers > 0, "pauses were drawn, some with an answer before the resume");
});

await test("a task that continues another begins from its latest results, at visit 0, in its sessions", async () => {
  await fc.assert(
    fc.property(planArb, scriptArb, planArb, fc.nat(NAMES.length), (plan, script, next, pick) => {
      const earlier = play(plan, script).step.state;
      const before = persisted(earlier);
      // Enter at a drawn stage of the new plan, or along start.to when the draw names none.
      const stage = Object.hasOwn(next.stages, NAMES[pick] ?? "") ? (NAMES[pick] ?? null) : null;
      const inherited = inheritedFrom(earlier, next);
      const data = { factory: "/f", request: "again", by: null, stage, from: ID, inherited };
      const { state, request, records } = reduce(next, null, {
        type: "started",
        id: "u",
        data,
      });
      assert.deepEqual(earlier, before, "the named task is not written into");
      assert.deepEqual(records[0], { type: "started", data });
      const kept = Object.entries(before.results).filter(([name]) =>
        Object.hasOwn(next.stages, name),
      );
      assert.deepEqual(
        state.results,
        Object.fromEntries(kept.map(([name, result]) => [name, { ...result, visit: 0 }])),
        "the latest results of the stages the new plan has, older than any work of the new task",
      );
      assert.deepEqual([state.chain, state.from], [ID, { task: ID, dir: before.dir }]);
      assert.ok(
        request !== null && request.effect === "u.1",
        "the new task counts its own effects",
      );
      if (request.kind === "workspace")
        assert.ok(next.workspace, "the workspace is asked for again");
      else
        assert.ok(
          !next.workspace &&
            ("session" in request
              ? request.session.startsWith(`${ID}/`)
              : request.kind === "before"),
        );
      if (request.kind === "judge")
        assert.deepEqual([stage, request.previous, state.visit], [null, null, 0]);
      if (request.kind !== "work" && request.kind !== "before") return;
      const last = before.last === null ? undefined : state.results[before.last];
      assert.deepEqual(
        [request.visit, request.previous, request.added, request.answers],
        [1, last?.text ?? null, last?.added, last?.answers ?? {}],
        "the first visit sees the last finished visit of the named task",
      );
      if (stage !== null) assert.equal(request.stage, stage);
    }),
    settings(200),
  );
});
