// Inline nested scopes (PROFILE.md and API.md "Nested scopes", DECISIONS.md 13): what compiles,
// who judges and in which session, what leaving a scope counts and records, and how a scope
// behaves under cancel, annotate, a restart, a held binding and a task that continues another.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import {
  EXTENSION,
  factory,
  refusal,
  scratch,
  start,
  turns,
  until,
  waitFor,
  wiring,
} from "./support.mjs";

const HEAD = `schemaVersion: "0.2.0"\nname: sample\nworkerDefaults: {model: local}\nrepositories: []\n`;
const HAND = "---\ndescription: Works in a part.\n---\nDo your part.\n";
const STAFF = { planner: HAND, checker: HAND };

// A part with two ways in, a check inside and a gate of its own that opens on a condition.
const PARTS = `${HEAD}blueprint:
  worker: lead
  start: {to: plan}
  stages:
    plan:
      worker: planner
      displayName: Planning
      description: Sketch, then detail.
      start:
        to:
          - {stage: sketch, when: A sketch is wanted.}
          - {stage: detail, when: The sketch is at hand.}
      stages:
        sketch:
          worker: planner
          prompt: Sketch it.
          to: detail
        detail:
          worker: maker
          prompt: Detail it.
          ${EXTENSION}: {check: sound}
          to: end
      gates:
        review: {prompt: Good?, when: A review is due., outputs: go | redo}
      to:
        - {stage: plan, when: The reviewer answered redo.}
        - {stage: build, when: The reviewer answered go.}
    build:
      worker: maker
      prompt: Build it.
      to: end
`;

// Three scopes inside one another, a leaf beside the second and one after the first.
const DEEP = `${HEAD}blueprint:
  worker: lead
  start: {to: outer}
  stages:
    outer:
      worker: planner
      start: {to: middle}
      stages:
        middle:
          worker: maker
          start: {to: inner}
          stages:
            inner:
              worker: checker
              start: {to: core}
              stages:
                core:
                  worker: checker
                  prompt: Do the core.
                  to: end
              to: end
          to: end
        beside:
          worker: planner
          prompt: Stand beside.
          to: end
      to: last
    last:
      worker: lead
      prompt: Finish.
      to: end
`;

/** @param {string} stage @returns {Edge[]} */
const to = (stage) => [{ stage, when: null }];

/** @param {import("node:test").TestContext} t @param {string} home @param {Wiring} wired */
async function boot(t, home, wired) {
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  return { api, human };
}

// A turn function that leaves the call named by `held` open, and answers every other as scripted.
/** @param {(x: TrustedInput) => boolean} held @param {TurnScript} [script] */
function holding(held, script) {
  return wiring((x) => (held(x) ? new Promise(() => {}) : script?.(x)));
}

/** @param {TrustedInput} x */
const atStart = (x) => x.kind === "judge" && x.stage === "start";

/** @type {TurnScript} */
const agree = (x) => (x.kind === "judge" ? { yes: true } : undefined);

// The judge of PARTS that wants a sketch first and a review after; the gate answer decides the rest.
/** @type {TurnScript} */
const sketchFirst = (x) => {
  if (x.kind !== "judge" || x.prompt.startsWith("The reviewer")) return undefined;
  return { yes: x.prompt !== "The sketch is at hand." };
};

/** @param {Wired} wired @param {string} task */
function turnsOf(wired, task) {
  return wired.calls.filter((call) => call.task === task && "kind" in call);
}

/** @param {TaskEvent[]} events @param {string} type @returns {JsonObject[]} */
function dataOf(events, type) {
  return events
    .filter((event) => event.type === type)
    .map(({ data: { at: _at, ...data } }) => data);
}

await test("a factory with nested scopes compiles to one flat map in which a stage names the scope around it", async () => {
  const { plan } = await compile(await factory(await scratch(), DEEP, STAFF));
  const none = { inputs: null, outputs: null, check: null, gates: [] };
  assert.deepEqual(plan, {
    worker: "lead",
    start: to("outer"),
    stages: {
      outer: { worker: "planner", ...none, to: to("last"), start: to("middle") },
      middle: { worker: "maker", ...none, to: to("end"), start: to("inner"), scope: "outer" },
      inner: { worker: "checker", ...none, to: to("end"), start: to("core"), scope: "middle" },
      core: { worker: "checker", prompt: "Do the core.", ...none, to: to("end"), scope: "inner" },
      beside: {
        worker: "planner",
        prompt: "Stand beside.",
        ...none,
        to: to("end"),
        scope: "outer",
      },
      last: { worker: "lead", prompt: "Finish.", ...none, to: to("end") },
    },
    workspace: false,
  });
  const parts = await compile(await factory(await scratch(), PARTS, STAFF));
  assert.deepEqual(
    Object.keys(parts.plan.stages.plan ?? {}),
    ["worker", "inputs", "outputs", "check", "gates", "to", "start"],
    "a display name and a description of a scope stage are accepted and stay out of the plan",
  );
});

await test("a scope is judged by its own worker in the session of that worker, and its own gate and edges by its parent's", async (t) => {
  const root = await scratch();
  const wired = wiring(sketchFirst);
  const { api, human } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(await factory(root, PARTS, STAFF)));
  const opened = await until(api, id);
  const waiting = await api.read(id);
  assert.deepEqual(
    [waiting.status, waiting.stage, waiting.gate?.name],
    ["waiting", "plan", "review"],
  );
  await api.send({ kind: "answer", key: "go", id, gate: waiting.gate?.id, text: "go" }, human);
  const events = [...opened, ...(await until(api, id, waiting.seq))];
  assert.equal((await api.read(id)).output, "build 4");
  assert.deepEqual(
    turnsOf(wired, id).map((x) => [x.kind, x.stage, x.visit, x.worker, x.session, x.previous]),
    [
      ["judge", "start", 0, "planner", `${id}/worker/planner`, null],
      ["work", "sketch", 1, "planner", `${id}/worker/planner`, null],
      ["work", "detail", 2, "maker", `${id}/worker/maker`, "sketch 1"],
      ["judge", "plan", 3, "lead", `${id}/worker/lead`, "detail 2"],
      ["judge", "plan", 3, "lead", `${id}/worker/lead`, "detail 2"],
      ["judge", "plan", 3, "lead", `${id}/worker/lead`, "detail 2"],
      ["work", "build", 4, "maker", `${id}/worker/maker`, "detail 2"],
    ],
    "the start of the part by its worker, the gate and the edges of the part by the foreman",
  );
  assert.ok(
    wired.calls.every((call) => !("scope" in call)),
    "no call input carries scope",
  );
  const review = { review: { text: "go", note: null } };
  assert.deepEqual(wired.calls.at(-1)?.results, {
    sketch: { visit: 1, text: "sketch 1", answers: {} },
    detail: { visit: 2, text: "detail 2", answers: {} },
    plan: { visit: 3, text: "detail 2", answers: review },
  });
  assert.deepEqual(
    events.map(({ type, data }) => [type, data.stage ?? data.from ?? null, data.scope ?? null]),
    [
      ["started", null, null],
      ["routed", "start", null],
      ["requested", "start", "plan"],
      ["returned", "start", "plan"],
      ["routed", "start", "plan"],
      ["entered", "sketch", "plan"],
      ["requested", "sketch", "plan"],
      ["returned", "sketch", "plan"],
      ["routed", "sketch", "plan"],
      ["entered", "detail", "plan"],
      ["requested", "detail", "plan"],
      ["returned", "detail", "plan"],
      ["requested", "detail", "plan"],
      ["returned", "detail", "plan"],
      ["routed", "detail", "plan"],
      ["exited", "plan", null],
      ["requested", "plan", null],
      ["returned", "plan", null],
      ["gate.opened", "plan", null],
      ["gate.answered", "plan", null],
      ["requested", "plan", null],
      ["returned", "plan", null],
      ["requested", "plan", null],
      ["returned", "plan", null],
      ["routed", "plan", null],
      ["entered", "build", null],
      ["requested", "build", null],
      ["returned", "build", null],
      ["routed", "build", null],
      ["completed", null, null],
    ],
  );
  assert.deepEqual(dataOf(events, "exited"), [{ stage: "plan", visit: 3 }]);
  assert.ok(
    events.every((event) => event.type !== "entered" || event.data.stage !== "plan"),
    "a scope stage has no entered",
  );
});

const SIBLINGS = `${HEAD}blueprint:
  worker: lead
  start: {to: left}
  stages:
    left:
      worker: planner
      start: {to: lin}
      stages:
        lin:
          worker: maker
          start: {to: [{stage: lwork, when: Begin.}]}
          stages:
            lwork:
              worker: maker
              prompt: Work on the left.
              to: end
          to: end
      to: right
    right:
      worker: maker
      start: {to: rin}
      stages:
        rin:
          worker: planner
          start: {to: [{stage: rwork, when: Begin.}]}
          stages:
            rwork:
              worker: planner
              prompt: Work on the right.
              to: end
          to: end
      to: end
`;

await test("two sibling scopes each hold a scope staffed by the other's worker, each judged in the session of its worker", async (t) => {
  const root = await scratch();
  const wired = wiring(agree);
  const { api } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(await factory(root, SIBLINGS, STAFF)));
  const events = await until(api, id);
  assert.deepEqual(
    turnsOf(wired, id).map((x) => [x.kind, x.stage, x.visit, x.worker, x.session]),
    [
      ["judge", "start", 0, "maker", `${id}/worker/maker`],
      ["work", "lwork", 1, "maker", `${id}/worker/maker`],
      ["judge", "start", 3, "planner", `${id}/worker/planner`],
      ["work", "rwork", 4, "planner", `${id}/worker/planner`],
    ],
  );
  assert.deepEqual(
    dataOf(events, "exited").map((data) => [data.stage, data.visit, data.scope]),
    [
      ["lin", 2, "left"],
      ["left", 3, undefined],
      ["rin", 5, "right"],
      ["right", 6, undefined],
    ],
  );
  assert.deepEqual(await api.read(id), {
    id,
    status: "completed",
    seq: events.length,
    stage: "right",
    output: "rwork 4",
  });
});

await test("the innermost end of three scopes leaves all three in a row, one visit and one exited each", async (t) => {
  const root = await scratch();
  const wired = wiring();
  const { api } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(await factory(root, DEEP, STAFF)));
  const events = await until(api, id);
  const types = events.map((event) => event.type);
  const first = types.indexOf("exited");
  assert.deepEqual(
    events.slice(first - 1, first + 6).map(({ type, data }) => [type, data.stage ?? data.from]),
    [
      ["routed", "core"],
      ["exited", "inner"],
      ["routed", "inner"],
      ["exited", "middle"],
      ["routed", "middle"],
      ["exited", "outer"],
      ["routed", "outer"],
    ],
  );
  assert.deepEqual(dataOf(events, "exited"), [
    { stage: "inner", visit: 2, scope: "middle" },
    { stage: "middle", visit: 3, scope: "outer" },
    { stage: "outer", visit: 4 },
  ]);
  const core = { visit: 1, text: "core 1", answers: {} };
  assert.deepEqual(wired.calls.at(-1)?.results, {
    core,
    inner: { ...core, visit: 2 },
    middle: { ...core, visit: 3 },
    outer: { ...core, visit: 4 },
  });
  assert.deepEqual(
    turnsOf(wired, id).map((x) => [x.stage, x.visit, x.session]),
    [
      ["core", 1, `${id}/worker/checker`],
      ["last", 5, `${id}/worker/lead`],
    ],
  );
  assert.equal((await api.read(id)).output, "last 5");
});

await test("a check that fails inside a scope fails the task there", async (t) => {
  const root = await scratch();
  const wired = wiring(agree);
  const sound = Object.assign(async () => ({ ok: false, reason: "too thin" }), { version: "1" });
  const { api } = await boot(t, join(root, "home"), { ...wired, checks: { sound } });
  const { id } = await api.send(start(await factory(root, PARTS, STAFF)));
  const events = await until(api, id);
  const { status, stage, error } = await api.read(id);
  assert.deepEqual(
    [status, stage, error?.code, error?.message],
    ["failed", "detail", "check", "too thin"],
  );
  const { error: _error, ...failed } = dataOf(events, "failed")[0] ?? {};
  assert.deepEqual(failed, { stage: "detail", visit: 2, scope: "plan" });
  assert.deepEqual(dataOf(events, "exited"), [], "the scope was not left");
});

await test("cancel inside a scope, and while the start of a scope is being judged", async () => {
  const root = await scratch();
  const dir = await factory(root, PARTS, STAFF);
  for (const [name, held, stage] of /** @type {const} */ ([
    ["inside", (/** @type {TrustedInput} */ x) => x.stage === "sketch", "sketch"],
    ["start", atStart, "plan"],
  ])) {
    const wired = holding(held, agree);
    const human = {};
    const api = await open({ ...wired, home: join(root, name), human });
    const { id } = await api.send(start(dir));
    const calls = name === "start" ? 1 : 2;
    await waitFor(() => wired.calls.length === calls);
    const running = await api.read(id);
    assert.deepEqual([running.status, running.stage], ["running", stage], name);
    const stopped = await api.send({ kind: "cancel", key: "stop", id, by: "user:ana" }, human);
    assert.deepEqual(stopped, { id, status: "cancelled", seq: running.seq + 1, stage }, name);
    const events = await until(api, id);
    assert.deepEqual(
      dataOf(events, "cancelled"),
      [{ by: "user:ana" }],
      "cancelled carries no scope",
    );
    await turns(3);
    assert.equal(wired.calls.length, calls, "no call follows the cancel");
    assert.deepEqual(await api.read(id), stopped, "nothing follows the cancel");
    await api.close();
  }
});

// Send a remark and return where its record says the task was.
/** @param {Api} api @param {object} human @param {string} id @param {string} key */
async function remark(api, human, id, key) {
  const { seq } = await api.send({ kind: "annotate", key, id, type: "note" }, human);
  const feed = api.watch(id, seq - 1)[Symbol.asyncIterator]();
  const { value: event } = await feed.next();
  await feed.return?.();
  const { at: _at, type: _type, data: _data, by: _by, ...where } = event?.data ?? {};
  return where;
}

await test("a remark records the stage and the scope: at the start of a scope, inside one, at its gate and after a failure at its start", async (t) => {
  const root = await scratch();
  const dir = await factory(root, PARTS, STAFF);
  // At the start of the part, while its worker judges the first start edge.
  const first = holding(atStart);
  const one = await boot(t, join(root, "one"), first);
  const begun = await one.api.send(start(dir));
  await waitFor(() => first.calls.length === 1);
  assert.deepEqual(await remark(one.api, one.human, begun.id, "at-start"), {
    stage: "plan",
    visit: null,
    scope: "plan",
  });
  // Inside the part, while a leaf works; then at the gate of the part, which lies in the root.
  /** @type {((result: unknown) => void)[]} */
  const sketching = [];
  const second = wiring((x) => {
    return x.stage === "sketch" ? new Promise((resolve) => sketching.push(resolve)) : agree(x);
  });
  const two = await boot(t, join(root, "two"), second);
  const inside = await two.api.send(start(dir));
  await waitFor(() => second.calls.length === 2);
  assert.deepEqual(await remark(two.api, two.human, inside.id, "inside"), {
    stage: "sketch",
    visit: 1,
    scope: "plan",
  });
  sketching[0]?.({ text: "sketched" });
  await until(two.api, inside.id, (await two.api.read(inside.id)).seq);
  assert.equal((await two.api.read(inside.id)).gate?.name, "review");
  assert.deepEqual(await remark(two.api, two.human, inside.id, "at-gate"), {
    stage: "plan",
    visit: 3,
  });
  // After the task failed at the start of the part: no start edge held.
  const third = wiring((x) => (x.kind === "judge" ? { yes: false } : undefined));
  const three = await boot(t, join(root, "three"), third);
  const lost = await three.api.send(start(dir));
  const events = await until(three.api, lost.id);
  const failed = await three.api.read(lost.id);
  assert.deepEqual(
    [failed.status, failed.stage, failed.error?.code, failed.error?.message],
    ["failed", "plan", "worker", "no condition of start held"],
  );
  const { error: _error, ...where } = dataOf(events, "failed")[0] ?? {};
  assert.deepEqual(where, { stage: "start", visit: 0, scope: "plan" });
  assert.deepEqual(await remark(three.api, three.human, lost.id, "after"), {
    stage: "plan",
    visit: null,
    scope: "plan",
  });
});

await test("the snapshot at the start of a scope is the same after a restart, and the judge is asked again under its effect", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const wired = holding(atStart);
  const first = await open({ ...wired, home, human: {} });
  const { id } = await first.send(start(await factory(root, PARTS, STAFF)));
  await waitFor(() => wired.calls.length === 1);
  const before = await first.read(id);
  assert.deepEqual(before, { id, status: "running", seq: 3, stage: "plan" });
  await first.close();
  const { api } = await boot(t, home, wired);
  assert.deepEqual(await api.read(id), before);
  await waitFor(() => wired.calls.length === 2);
  assert.deepEqual(wired.calls[1], wired.calls[0], "the same effect ID and input");
  const { stage, visit, worker, session } = wired.calls[1] ?? {};
  assert.deepEqual(
    [stage, visit, worker, session],
    ["start", 0, "planner", `${id}/worker/planner`],
  );
});

await test("a binding changed while a task waits at the gate of a scope stage holds it, and the pinned version releases it", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const wired = wiring(sketchFirst);
  const first = await open({ ...wired, home, human: {} });
  const { id } = await first.send(start(await factory(root, PARTS, STAFF)));
  await until(first, id);
  const waiting = await first.read(id);
  assert.deepEqual([waiting.stage, waiting.gate?.name], ["plan", "review"]);
  await first.close();
  const moved = wiring(sketchFirst);
  const changed = await open({
    ...moved,
    turn: Object.assign(moved.turn, { version: "2" }),
    home,
    human: {},
  });
  const held = await changed.read(id);
  assert.deepEqual(
    [held.status, held.stage, held.seq, held.error?.code],
    ["waiting", "plan", waiting.seq, "unbound"],
  );
  await changed.close();
  const { api, human } = await boot(t, home, wired);
  assert.deepEqual(await api.read(id), waiting);
  await api.send({ kind: "answer", key: "go", id, gate: waiting.gate?.id, text: "go" }, human);
  await until(api, id, waiting.seq);
  assert.equal((await api.read(id)).status, "completed");
  assert.deepEqual(moved.calls, [], "the host with the other version called nothing");
});

// A task of PARTS that has ended, completed through the gate or cancelled at it.
/** @param {Api} api @param {object} human @param {string} dir @param {string} [text] */
async function ended(api, human, dir, text) {
  const { id } = await api.send(start(dir, `first-${text}`));
  await until(api, id);
  const { gate, seq } = await api.read(id);
  const command =
    text === undefined ? { kind: "cancel" } : { kind: "answer", gate: gate?.id, text };
  await api.send({ ...command, key: `end-${id}`, id }, human);
  await until(api, id, seq);
  return id;
}

await test("a task that continues another at a scope stage has the start of that scope judged on the inherited output", async (t) => {
  const root = await scratch();
  const wired = wiring(sketchFirst);
  const { api, human } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, PARTS, STAFF);
  const earlier = await ended(api, human, dir, "go");
  const next = await api.send({ ...start(dir, "again"), from: earlier, stage: "plan" });
  await until(api, next.id);
  const review = { review: { text: "go", note: null } };
  assert.deepEqual(
    turnsOf(wired, next.id)
      .slice(0, 2)
      .map((x) => [x.kind, x.stage, x.visit, x.session, x.previous, x.answers]),
    [
      ["judge", "start", 0, `${earlier}/worker/planner`, "build 4", {}],
      ["work", "sketch", 1, `${earlier}/worker/planner`, "build 4", {}],
    ],
    "the worker goes on in its session of the first task, on the output that arrived",
  );
  assert.deepEqual(turnsOf(wired, next.id)[0]?.results, {
    sketch: { visit: 0, text: "sketch 1", answers: {} },
    detail: { visit: 0, text: "detail 2", answers: {} },
    plan: { visit: 0, text: "detail 2", answers: review },
    build: { visit: 0, text: "build 4", answers: {} },
  });
});

const NO_PART = `${HEAD}blueprint:
  worker: lead
  start: {to: detail}
  stages:
    detail:
      worker: maker
      prompt: Detail it.
      to: end
`;

await test("a task that continues another into a plan without the scope it ended in has no previous and keeps the results of the stages that remain", async (t) => {
  const root = await scratch();
  const wired = wiring(sketchFirst);
  const { api, human } = await boot(t, join(root, "home"), wired);
  const earlier = await ended(api, human, await factory(root, PARTS, STAFF));
  const flat = await factory(root, NO_PART, STAFF);
  const next = await api.send({ ...start(flat, "flat"), from: earlier });
  await until(api, next.id);
  const [only, ...rest] = turnsOf(wired, next.id);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [only?.stage, only?.previous, only?.answers, only?.session],
    ["detail", null, {}, `${earlier}/worker/maker`],
    "the earlier task ended at the gate of plan, a stage this plan lacks",
  );
  assert.deepEqual(only?.results, { detail: { visit: 0, text: "detail 2", answers: {} } });
});

// The names of PARTS the other way round: plan is a leaf and detail is a scope stage.
const SWAPPED = `${HEAD}blueprint:
  worker: lead
  start: {to: plan}
  stages:
    plan:
      worker: planner
      prompt: Plan it in one go.
      to: detail
    detail:
      worker: maker
      start: {to: [{stage: fine, when: Begin.}]}
      stages:
        fine:
          worker: maker
          prompt: Work out the fine points.
          to: end
      to: end
`;

await test("each worker goes on in its session when a scope becomes a leaf and a leaf a scope", async (t) => {
  const root = await scratch();
  const wired = wiring((x) => (x.prompt === "Begin." ? { yes: true } : sketchFirst(x)));
  const { api, human } = await boot(t, join(root, "home"), wired);
  const earlier = await ended(api, human, await factory(root, PARTS, STAFF), "go");
  const before = turnsOf(wired, earlier).map((x) => [x.kind, x.stage, x.session]);
  assert.deepEqual(before.slice(0, 3), [
    ["judge", "start", `${earlier}/worker/planner`],
    ["work", "sketch", `${earlier}/worker/planner`],
    ["work", "detail", `${earlier}/worker/maker`],
  ]);
  const next = await api.send({
    ...start(await factory(root, SWAPPED, STAFF), "swap"),
    from: earlier,
  });
  await until(api, next.id);
  assert.deepEqual(
    turnsOf(wired, next.id).map((x) => [x.kind, x.stage, x.session]),
    [
      ["work", "plan", `${earlier}/worker/planner`],
      ["judge", "start", `${earlier}/worker/maker`],
      ["work", "fine", `${earlier}/worker/maker`],
    ],
  );
  assert.equal((await api.read(next.id)).status, "completed");
});

const ASKED = `${HEAD}blueprint:
  worker: lead
  start: {to: [{stage: one, when: The request is clear.}]}
  stages:
    one:
      worker: maker
      prompt: Do the one thing.
      to: end
`;

await test("a continued task has the root's start judged on nothing while its first leaf receives the inherited output", async (t) => {
  const root = await scratch();
  const wired = wiring(agree);
  const { api } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, ASKED, STAFF);
  const earlier = await api.send(start(dir));
  await until(api, earlier.id);
  const next = await api.send({ ...start(dir, "again"), from: earlier.id });
  await until(api, next.id);
  assert.deepEqual(
    turnsOf(wired, next.id).map((x) => [x.kind, x.stage, x.visit, x.previous, x.answers]),
    [
      ["judge", "start", 0, null, {}],
      ["work", "one", 1, "one 1", {}],
    ],
  );
});

/** @param {string} from @param {string} into @returns {(yaml: string) => string} */
const swap = (from, into) => (yaml) => yaml.replace(from, into);
const SCOPE_FIELD = "          start: {to: inner}";

// One change to DEEP each, with the refusal PROFILE.md names for it.
/** @type {[string, FaultCode, (yaml: string) => string][]} */
const REFUSED = [
  ["a name used at two depths", "invalid", swap("beside:", "core:")],
  [
    "an edge to a stage of another scope",
    "invalid",
    swap("core.\n                  to: end", "core.\n                  to: beside"),
  ],
  [
    "an edge to a stage of the scope around",
    "invalid",
    swap("beside.\n          to: end", "beside.\n          to: last"),
  ],
  [
    "a start edge to a stage of another scope",
    "invalid",
    swap("start: {to: core}", "start: {to: beside}"),
  ],
  [
    "a start edge to end in a nested scope",
    "invalid",
    swap("start: {to: core}", "start: {to: end}"),
  ],
  [
    "an end a nested scope cannot reach",
    "invalid",
    swap("core.\n                  to: end", "core.\n                  to: core"),
  ],
  [
    "the foreman on a leaf inside a nested scope",
    "invalid",
    swap("worker: checker\n                  prompt", "worker: lead\n                  prompt"),
  ],
  [
    "the foreman on a scope stage inside a nested scope",
    "invalid",
    swap("worker: checker\n              start", "worker: lead\n              start"),
  ],
  [
    "the foreman on a scope stage of the root",
    "invalid",
    swap("worker: planner\n      start", "worker: lead\n      start"),
  ],
  [
    "a scope stage with the worker of its parent",
    "invalid",
    swap("worker: checker\n              start", "worker: maker\n              start"),
  ],
  [
    "a scope stage with the worker of a scope two levels around it",
    "invalid",
    swap("worker: checker\n              start", "worker: planner\n              start"),
  ],
  [
    "inputs on a scope stage",
    "unsupported",
    swap(SCOPE_FIELD, `          inputs: The plan.\n${SCOPE_FIELD}`),
  ],
  [
    "outputs on a scope stage",
    "unsupported",
    swap(SCOPE_FIELD, `          outputs: The parts.\n${SCOPE_FIELD}`),
  ],
  [
    "a check on a scope stage",
    "unsupported",
    swap(SCOPE_FIELD, `          ${EXTENSION}: {check: sound}\n${SCOPE_FIELD}`),
  ],
  [
    "a prompt on a scope stage",
    "invalid",
    swap(SCOPE_FIELD, `          prompt: Do it all.\n${SCOPE_FIELD}`),
  ],
  [
    "an imported scope",
    "unsupported",
    swap("      worker: lead\n      prompt: Finish.\n", "      extends: warp/core@^1\n"),
  ],
  [
    "a scope stage without stages",
    "invalid",
    swap(
      "              stages:\n                core:\n                  worker: checker\n                  prompt: Do the core.\n                  to: end\n",
      "",
    ),
  ],
];

await test("a scope that breaks a rule of the profile is refused before any call", async (t) => {
  const root = await scratch();
  const wired = wiring();
  const { api } = await boot(t, join(root, "home"), wired);
  for (const [name, code, change] of REFUSED) {
    const yaml = change(DEEP);
    assert.notEqual(yaml, DEEP, name);
    const dir = await factory(root, yaml, STAFF);
    await assert.rejects(api.send(start(dir, name)), refusal(code), name);
  }
  assert.deepEqual(wired.calls, [], "no function was called");
  // The same file unchanged starts, so each refusal above is owed to its one change, and the
  // first events of the home are those of this task: no refused start left one.
  const { id } = await api.send(start(await factory(root, DEEP, STAFF), "whole"));
  const events = await until(api, id);
  const feed = api.watch(null);
  const seen = [];
  while (seen.length < events.length) seen.push((await feed.next()).value);
  await feed.return?.();
  assert.deepEqual(seen, events);
});
