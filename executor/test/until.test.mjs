// until on start (API.md, DECISIONS.md 14): a task completes the first time the named stage is
// done, with that stage's result, and none of the stage's edges is evaluated.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { EXTENSION, factory, refusal, scratch, start, until, wiring } from "./support.mjs";

const HAND = "---\ndescription: Works in a part.\n---\nDo your part.\n";

// A leaf, a part, a checked stage with two gates whose first edge leads back to it, a stage
// whose only gate has a condition, and a stage no edge leads to.
const FLOW = `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
  start: {to: draft}
  stages:
    draft:
      worker: lead
      prompt: Draft it.
      to: part
    part:
      worker: planner
      start: {to: inner}
      stages:
        inner:
          worker: planner
          prompt: Work inside.
          to: end
      to: check
    check:
      worker: maker
      prompt: Check it.
      ${EXTENSION}: {check: sound}
      gates:
        first: {prompt: Good?, outputs: go}
        second: {prompt: Sure?, when: A second look is due., outputs: go | redo}
      to:
        - {stage: check, when: Another round is due.}
        - {stage: end, when: The work is done.}
    quiet:
      worker: maker
      prompt: Work quietly.
      gates:
        maybe: {prompt: Sure?, when: A look is due., outputs: go}
      to: end
    aside:
      worker: maker
      prompt: Step aside.
      to: end
`;

/** @type {TurnScript} */
const twice = (x) =>
  x.kind === "judge" ? { yes: x.prompt === "A second look is due." } : undefined;

// Start a task of FLOW with these fields and follow it to its first pause or its end.
/** @param {import("node:test").TestContext} t @param {JsonObject} fields @param {Partial<Wiring>} [bound] */
async function begin(t, fields, bound) {
  const root = await scratch();
  const wired = { ...wiring(twice), ...bound };
  const human = {};
  const home = join(root, "home");
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  const dir = await factory(root, FLOW, { planner: HAND });
  const command = { ...start(dir), ...fields };
  const { id } = await api.send(command);
  const events = await until(api, id);
  return { api, human, home, dir, command, id, events, wired, root };
}

/** @param {Wired} wired @returns {unknown[][]} */
function made(wired) {
  const turnCalls = wired.calls.filter((call) => "kind" in call);
  return turnCalls.map((x) => [x.kind, x.stage, x.visit]);
}

/** @param {TaskEvent[]} events @param {number} count */
function last(events, count) {
  return events.slice(-count).map(({ type, data }) => [type, data.stage ?? null]);
}

/** @param {Api} api @param {object} human @param {string} id @param {string} text */
async function answer(api, human, id, text) {
  const { gate, seq } = await api.read(id);
  await api.send({ kind: "answer", key: `${gate?.id}`, id, gate: gate?.id, text }, human);
  return until(api, id, seq);
}

await test("until on a leaf completes the task with that leaf's text once its work has finished", async (t) => {
  const { api, id, events, wired } = await begin(t, { until: "draft" });
  assert.deepEqual(await api.read(id), {
    id,
    status: "completed",
    seq: events.length,
    stage: "draft",
    output: "draft 1",
  });
  assert.deepEqual(made(wired), [["work", "draft", 1]]);
  assert.equal(events[0]?.data.until, "draft");
  assert.deepEqual(
    events.map((event) => event.type),
    ["started", "routed", "entered", "requested", "returned", "completed"],
    "no edge of the stage is followed",
  );
});

await test("until on a scope stage completes the task when the scope is left, and until on a stage inside it before that", async (t) => {
  const whole = await begin(t, { until: "part" });
  assert.equal((await whole.api.read(whole.id)).output, "inner 2");
  assert.deepEqual(made(whole.wired), [
    ["work", "draft", 1],
    ["work", "inner", 2],
  ]);
  assert.deepEqual(last(whole.events, 3), [
    ["routed", null],
    ["exited", "part"],
    ["completed", null],
  ]);
  const inside = await begin(t, { until: "inner" });
  const { stage, output } = await inside.api.read(inside.id);
  assert.deepEqual([stage, output], ["inner", "inner 2"]);
  assert.deepEqual(last(inside.events, 2), [
    ["returned", "inner"],
    ["completed", null],
  ]);
});

await test("until on the stage a task enters at completes after the last gate of that visit, and its own edge back is never taken", async (t) => {
  const { api, human, id, events, wired } = await begin(t, { stage: "check", until: "check" });
  assert.equal((await api.read(id)).gate?.name, "first");
  const afterFirst = await answer(api, human, id, "go");
  const waiting = await api.read(id);
  assert.deepEqual(
    [waiting.status, waiting.gate?.name],
    ["waiting", "second"],
    "the first answer does not complete the task",
  );
  const afterSecond = await answer(api, human, id, "redo");
  assert.deepEqual(
    afterSecond.map((event) => event.type),
    ["gate.answered", "completed"],
    "no judge call for an edge and no routed record follows the last answer",
  );
  const done = await api.read(id);
  assert.deepEqual([done.status, done.stage, done.output], ["completed", "check", "check 1"]);
  assert.deepEqual(
    made(wired),
    [
      ["work", "check", 1],
      ["judge", "check", 1],
    ],
    "one visit, and the one judgment is that of the second gate",
  );
  const all = [...events, ...afterFirst, ...afterSecond];
  assert.ok(all.every((event) => event.type !== "routed"));
});

await test("until on a stage whose only gate is judged closed completes without waiting", async (t) => {
  const { api, id, events, wired } = await begin(t, { stage: "quiet", until: "quiet" });
  assert.equal((await api.read(id)).output, "quiet 1");
  assert.deepEqual(made(wired), [
    ["work", "quiet", 1],
    ["judge", "quiet", 1],
  ]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["started", "entered", "requested", "returned", "requested", "returned", "completed"],
  );
});

await test("until on a stage whose check fails fails the task", async (t) => {
  const sound = Object.assign(async () => ({ ok: false, reason: "not sound" }), { version: "1" });
  const { api, id } = await begin(t, { stage: "check", until: "check" }, { checks: { sound } });
  const { status, error } = await api.read(id);
  assert.deepEqual([status, error?.code, error?.message], ["failed", "check", "not sound"]);
});

await test("until on a stage the task never reaches lets it complete at the end of the root", async (t) => {
  const { api, id, events } = await begin(t, { stage: "quiet", until: "aside" });
  assert.equal((await api.read(id)).output, "quiet 1");
  assert.deepEqual(last(events, 2), [
    ["routed", null],
    ["completed", null],
  ]);
  assert.equal(events.at(-2)?.data.to, "end");
});

await test("a task with until shares its compilation with one without, and a task that continues it runs on past that stage", async (t) => {
  const { api, dir, id, events } = await begin(t, { until: "draft" });
  const next = await api.send({ ...start(dir, "on"), from: id, stage: "draft" });
  const more = await until(api, next.id);
  const { plan, until: stop } = more[0]?.data ?? {};
  assert.deepEqual([plan, stop], [events[0]?.data.plan, null]);
  const paused = await api.read(next.id);
  assert.deepEqual(
    [paused.status, paused.stage, paused.gate?.name],
    ["waiting", "check", "first"],
    "the new task has only the until its own command gave",
  );
});

await test("until is kept across a restart at its gate, and counts as content of a repeated key", async (t) => {
  const first = await begin(t, { stage: "check", until: "check" });
  const waiting = await first.api.read(first.id);
  await first.api.close();
  const human = {};
  const api = await open({ ...first.wired, home: first.home, human });
  t.after(() => api.close());
  assert.deepEqual(await api.read(first.id), waiting);
  assert.deepEqual(await api.send(first.command), waiting, "the same until returns the task");
  for (const other of [{ until: "quiet" }, { until: undefined }]) {
    await assert.rejects(api.send({ ...first.command, ...other }), refusal("conflict"));
  }
  await answer(api, human, first.id, "go");
  await answer(api, human, first.id, "go");
  const done = await api.read(first.id);
  assert.deepEqual([done.status, done.output], ["completed", "check 1"]);
  assert.deepEqual(await api.send(first.command), done, "also after the task completed");
  await assert.rejects(api.send({ ...first.command, until: "quiet" }), refusal("conflict"));
});

await test("until that names no stage of the plan, or is no name, is invalid and starts nothing", async (t) => {
  const { api, dir, wired } = await begin(t, { until: "draft" });
  const calls = wired.calls.length;
  for (const value of ["nowhere", "", 7, null, ["draft"]]) {
    const command = { ...start(dir, `bad-${JSON.stringify(value)}`), until: value };
    await assert.rejects(api.send(command), (error) => {
      assert.equal(/** @type {Fault} */ (error).path, "until");
      return refusal("invalid")(error);
    });
  }
  assert.equal(wired.calls.length, calls, "no function was called");
});
