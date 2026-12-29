import { strict as assert } from "node:assert";
import { test } from "node:test";
import { reduce } from "../src/engine/reduce.mjs";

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
  const refused = reduce(plan, prepared.state, {
    type: "returned",
    data: { effect: "t.2", yes: false },
  });
  assert.deepEqual(
    [refused.state.status, refused.state.error?.code, refused.state.dir],
    ["failed", "worker", "/w"],
  );
});
