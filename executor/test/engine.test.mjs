import { strict as assert } from "node:assert";
import { test } from "node:test";
import { reduce } from "../src/engine/reduce.mjs";
import { inheritedFrom } from "./support.mjs";

/** @type {Plan} */
const LOOP = {
  worker: "lead",
  workspace: false,
  start: [{ stage: "spin", when: null }],
  stages: {
    spin: {
      worker: "lead",
      prompt: "Go round.",
      inputs: null,
      outputs: null,
      check: null,
      gates: [{ name: "review", prompt: "Good?", when: "A review is due.", outputs: "go | redo" }],
      to: [
        { stage: "spin", when: "Another round." },
        { stage: "end", when: "Done." },
      ],
    },
  },
};

/** @param {Plan} plan @param {(call: WorkRequest) => CallOutcome} respond @returns {{ state: TaskState, types: string[], request: WorkRequest | null }} */
function drive(plan, respond) {
  const data = { factory: "/f", request: "r", by: null };
  let step = reduce(plan, null, { type: "started", id: "t", data });
  const types = step.records.map((record) => record.type);
  while (step.request !== null) {
    step = reduce(plan, step.state, { type: "returned", data: respond(step.request) });
    types.push(...step.records.map((record) => record.type));
  }
  return { state: step.state, types, request: step.request };
}

/** @param {WorkRequest} call @param {boolean} yes @returns {CallOutcome} */
const reply = (call, yes) =>
  call.kind === "work" ? { effect: call.effect, text: "x" } : { effect: call.effect, yes };

/** @param {string} id @param {unknown} text @returns {EngineInput} */
function answer(id, text) {
  return { type: "gate.answered", data: { gate: id, text, note: null, by: null } };
}

await test("a task fails with limit before its 33rd visit", () => {
  const { state, types } = drive(LOOP, (call) =>
    reply(call, call.kind === "judge" && call.prompt === "Another round."),
  );
  assert.equal(state.status, "failed");
  assert.equal(state.error?.code, "limit");
  assert.equal(state.visit, 32);
  assert.equal(types.filter((type) => type === "entered").length, 32);
  assert.equal(types.at(-1), "failed");
});

await test("no true condition fails the task", () => {
  const { state } = drive(LOOP, (call) => reply(call, false));
  assert.equal(state.status, "failed");
  assert.equal(state.error?.code, "worker");
  assert.match(state.error?.message ?? "", /no condition of spin held/);
});

await test("the first true condition wins and later ones are never asked", () => {
  /** @type {string[]} */
  const asked = [];
  const { state } = drive(LOOP, (call) => {
    if (call.kind === "judge") asked.push(call.prompt);
    return reply(call, call.kind === "judge" && call.prompt === "Done.");
  });
  assert.equal(state.status, "completed");
  assert.deepEqual(asked, ["A review is due.", "Another round.", "Done."]);
});

await test("a judge opens a gate and cannot satisfy it; only a declared word does", () => {
  const { state, request } = drive(LOOP, (call) => reply(call, true));
  assert.equal(state.status, "waiting");
  assert.equal(request, null, "a waiting task has no outstanding work");
  const gate = state.gate?.id ?? "";
  assert.throws(
    () => reduce(LOOP, state, { type: "returned", data: { effect: "t.2", yes: true } }),
    { code: "conflict" },
  );
  assert.throws(() => reduce(LOOP, state, answer(gate, "yes")), { code: "answer" });
  assert.throws(() => reduce(LOOP, state, answer(gate, "go | redo")), { code: "answer" });
  assert.throws(() => reduce(LOOP, state, answer("t.v0.g0", "go")), { code: "conflict" });
  assert.equal(state.status, "waiting", "refusals leave the state as it was");
  const next = reduce(LOOP, state, answer(gate, "redo"));
  assert.deepEqual(next.state.results.spin?.answers, { review: { text: "redo", note: null } });
  assert.equal(next.request?.kind, "judge", "the conditions decide what the word leads to");
});

await test("a finished task accepts no further input", () => {
  const { state } = drive(LOOP, (call) => reply(call, false));
  assert.throws(() => reduce(LOOP, state, { type: "cancelled", data: { by: null } }), {
    code: "conflict",
  });
});

await test("the reducer is deterministic: the same inputs give the same state, records and request", () => {
  const first = drive(LOOP, (call) =>
    reply(call, call.kind === "judge" && call.prompt === "Done."),
  );
  const second = drive(LOOP, (call) =>
    reply(call, call.kind === "judge" && call.prompt === "Done."),
  );
  assert.deepEqual(first, second);
});

await test("conditions on start are judged with no previous result; workspace comes first", () => {
  /** @type {Plan} */
  const plan = {
    ...LOOP,
    workspace: true,
    start: [{ stage: "spin", when: "The request is clear." }],
  };
  const data = { factory: "/f", request: "r", by: null };
  const started = reduce(plan, null, { type: "started", id: "t", data });
  assert.deepEqual(started.request, { effect: "t.1", stage: "start", visit: 0, kind: "workspace" });
  const prepared = reduce(plan, started.state, {
    type: "prepared",
    data: { effect: "t.1", dir: "/w" },
  });
  assert.deepEqual(prepared.request, {
    effect: "t.2",
    stage: "start",
    visit: 0,
    previous: null,
    answers: {},
    kind: "judge",
    worker: "lead",
    session: "t/foreman",
    prompt: "The request is clear.",
  });
  const asked = { effect: "t.2", kind: "judge", stage: "start", visit: 0, worker: "lead" };
  assert.deepEqual(prepared.records.at(-1), {
    type: "requested",
    data: { ...asked, session: "t/foreman", on: "edge", index: 0 },
  });
  const agreed = reduce(plan, prepared.state, {
    type: "returned",
    data: { effect: "t.2", yes: true },
  });
  assert.deepEqual(
    agreed.request,
    {
      effect: "t.3",
      stage: "spin",
      visit: 1,
      previous: null,
      answers: {},
      kind: "work",
      worker: "lead",
      session: "t/foreman",
      prompt: "Go round.",
    },
    "inputs and outputs the stage does not declare are left out",
  );
  const refused = reduce(plan, prepared.state, {
    type: "returned",
    data: { effect: "t.2", yes: false },
  });
  assert.deepEqual(
    [refused.state.status, refused.state.error?.code, refused.state.dir],
    ["failed", "worker", "/w"],
  );
});

const SPIN = /** @type {Stage} */ (LOOP.stages.spin);
const TO_END = { stage: "end", when: null };

await test("a task enters at the stage its start names, after the workspace and past start.to", () => {
  /** @type {Plan} */
  const plan = {
    ...LOOP,
    workspace: true,
    start: [{ stage: "spin", when: "The request is clear." }],
    stages: { ...LOOP.stages, aside: { ...SPIN, worker: "hand", gates: [], to: [TO_END] } },
  };
  const data = { factory: "/f", request: "r", by: null, stage: "aside", from: null };
  const started = reduce(plan, null, { type: "started", id: "t", data });
  assert.deepEqual(started.records[0], { type: "started", data });
  assert.equal(started.request?.kind, "workspace");
  const prepared = reduce(plan, started.state, {
    type: "prepared",
    data: { effect: "t.1", dir: "/w" },
  });
  assert.deepEqual(
    prepared.records.map((record) => record.type),
    ["prepared", "entered", "requested"],
    "no edge of start is judged or followed",
  );
  assert.deepEqual(prepared.records[1]?.data, {
    stage: "aside",
    visit: 1,
    worker: "hand",
    session: "t/aside",
  });
  const done = reduce(plan, prepared.state, {
    type: "returned",
    data: { effect: "t.2", text: "x" },
  });
  assert.deepEqual([done.state.status, done.state.output, done.state.visit], ["completed", "x", 1]);
  for (const stage of ["nowhere", "end", "start", "toString"]) {
    const input = /** @type {EngineInput} */ ({
      type: "started",
      id: "t",
      data: { ...data, stage },
    });
    assert.throws(() => reduce(plan, null, input), { code: "invalid", path: "stage" }, stage);
  }
});

await test("a task that continues another keeps its results at visit 0 and its sessions", () => {
  const first = drive(LOOP, (call) => reply(call, call.kind === "judge"));
  assert.equal(first.state.status, "waiting");
  const earlier = { ...first.state, dir: "/w", results: { ...first.state.results } };
  earlier.results.gone = { visit: 3, text: "dropped", answers: {} };
  /** @type {Plan} */
  const plan = { ...LOOP, start: [{ stage: "spin", when: "The request is clear." }] };
  const data = { factory: "/f", request: "again", by: null, stage: null, from: "t" };
  const begun = { ...data, inherited: inheritedFrom(earlier, plan) };
  const second = reduce(plan, null, { type: "started", id: "u", data: begun });
  assert.deepEqual(second.state.results, { spin: { visit: 0, text: "x", answers: {} } });
  assert.deepEqual(
    [second.state.chain, second.state.from, second.state.visit, second.state.effect],
    ["t", { task: "t", dir: "/w" }, 0, "u.1"],
  );
  assert.equal(earlier.results.spin?.visit, 1, "the named task is not written into");
  // A condition on start is still judged with no previous result, in the session of the chain.
  const judge = /** @type {TurnRequest} */ (second.request);
  assert.deepEqual(
    [judge.kind, judge.session, judge.previous, judge.answers],
    ["judge", "t/foreman", null, {}],
  );
  const entered = reduce(plan, second.state, {
    type: "returned",
    data: { effect: "u.1", yes: true },
  });
  const work = /** @type {TurnRequest} */ (entered.request);
  assert.deepEqual(
    [work.kind, work.visit, work.session, work.previous],
    ["work", 1, "t/foreman", "x"],
    "the first visit sees the last finished result of the named task",
  );
  // A third task of the chain is named after the first, not after the one it continues.
  const inherited = inheritedFrom(entered.state, plan);
  const third = reduce(plan, null, {
    type: "started",
    id: "v",
    data: { ...data, from: "u", inherited },
  });
  assert.deepEqual([third.state.chain, third.state.from?.task], ["t", "u"]);
});

await test("a remark is recorded with where the task was and leaves the state as it is", () => {
  const { state } = drive(LOOP, (call) => reply(call, call.kind === "judge"));
  const data = { type: "message", data: { text: "Shorter" }, by: "user:ana" };
  const noted = reduce(LOOP, state, { type: "annotated", data });
  assert.deepEqual(noted.records, [
    { type: "annotated", data: { ...data, stage: "spin", visit: 1 } },
  ]);
  assert.deepEqual([noted.state, noted.request], [state, null]);
  const ended = reduce(LOOP, state, { type: "cancelled", data: { by: null } }).state;
  assert.deepEqual(reduce(LOOP, ended, { type: "annotated", data }).state, ended);
  assert.throws(() => reduce(LOOP, null, { type: "annotated", data }), { code: "missing" });
});

await test("leaving a scope counts one visit: at visit 32 it is left, and at visit 33 the task fails with limit", () => {
  const { prompt: _prompt, ...bare } = SPIN;
  const part = { ...bare, worker: "hand", gates: [], to: [TO_END] };
  /** @type {Plan} */
  const plan = {
    worker: "lead",
    workspace: false,
    start: [{ stage: "part", when: null }],
    stages: {
      part: { ...part, start: [{ stage: "spin", when: null }] },
      spin: { ...SPIN, worker: "hand", gates: [], scope: "part" },
    },
  };
  /** @param {number} rounds The visits of the leaf before its worker says the work is done. */
  const after = (rounds) =>
    drive(plan, (call) => {
      const more = call.kind === "judge" && call.prompt === "Another round.";
      return reply(call, more === call.visit < rounds);
    });
  const left = after(31);
  assert.deepEqual(
    [left.state.status, left.state.visit, left.state.results.part, left.types.at(-3)],
    ["completed", 32, { visit: 32, text: "x", answers: {} }, "exited"],
    "31 visits of the leaf, and the scope is left on visit 32",
  );
  const spent = after(32);
  assert.deepEqual(
    [spent.state.status, spent.state.error?.code, spent.state.visit, spent.state.stage],
    ["failed", "limit", 32, "spin"],
  );
  assert.deepEqual(
    [spent.types.includes("exited"), spent.types.at(-2), spent.types.at(-1)],
    [false, "routed", "failed"],
    "the edge to end was taken and the scope was not left",
  );
  assert.equal(spent.state.results.part, undefined);
});
