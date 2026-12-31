// The property DECISIONS.md 13 names, over generated blueprints with scopes to depth three and
// generated gate answers. What a stage is, who staffs it and which scope lies around it is read
// from the generated blueprint, never from the compiled plan, so the plan is held to it.
import { strict as assert } from "node:assert";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import * as fc from "fast-check";
import { stringify } from "yaml";
import { reduce } from "../src/engine/reduce.mjs";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import { settings } from "./property.mjs";
import { EXTENSION, factory, firstInputs, scratch, turns, wiring } from "./support.mjs";

const WORKERS = ["hand", "aide", "mate", "peer"];
const WORKER = "---\ndescription: Works in a part.\n---\nDo your part.\n";
const STAFF = Object.fromEntries(WORKERS.map((name) => [name, WORKER]));
const HEAD = { schemaVersion: "0.2.0", name: "sample", workerDefaults: { model: "local" } };
const PLACELESS = ["started", "prepared", "completed", "cancelled"];

const alone = fc.constantFrom(null, null, true, false);
const leafArb = fc.record({
  own: fc.boolean(),
  folder: fc.boolean(),
  wait: fc.constantFrom(false, false, false, true),
  alone,
  worker: fc.nat(5),
  gate: fc.constantFrom(0, 0, 1, 2),
  back: fc.nat(2),
  start: fc.constant(0),
  kids: fc.constant(null),
});
/** @param {fc.Arbitrary<ScopeShape>} inner @returns {fc.Arbitrary<ScopeShape>} */
const scopeArb = (inner) =>
  fc.record({
    own: fc.constant(false),
    folder: fc.constant(false),
    wait: fc.constant(false),
    alone,
    worker: fc.nat(3),
    gate: fc.constantFrom(0, 0, 1, 2),
    back: fc.nat(2),
    start: fc.nat(2),
    kids: fc.array(inner, { minLength: 1, maxLength: 3 }),
  });
const third = scopeArb(leafArb);
const second = scopeArb(fc.oneof(leafArb, third));
const first = scopeArb(fc.oneof(leafArb, second));
/** @type {fc.Arbitrary<ScopeRun>} */
const runArb = fc.record({
  root: fc.record({
    alone,
    start: fc.nat(2),
    kids: fc.array(fc.oneof(leafArb, first), { minLength: 1, maxLength: 3 }),
  }),
  words: fc.array(fc.constantFrom("go", "redo", "redo"), { maxLength: 5 }),
  bias: fc.nat(5),
  entry: fc.option(fc.nat(40), { nil: null }),
  until: fc.option(fc.nat(40), { nil: null }),
  cut: fc.nat(200),
});

/** @type {ScopeShape} */
const LEAF = {
  own: false,
  folder: false,
  wait: false,
  alone: null,
  worker: 0,
  gate: 0,
  back: 0,
  start: 0,
  kids: null,
};
/** @param {number} gate @param {ScopeShape[]} kids @returns {ScopeShape} */
const part = (gate, kids) => ({ ...LEAF, gate, kids });
const DRAWN = { bias: 0, entry: null, until: null, cut: 0 };
// Two runs that reach every case the property has to have met.
/** @type {[ScopeRun][]} */
const EVERY_CASE = [
  // Enters at the gated leaf three scopes deep, leaves all three and stops at the outermost.
  [
    {
      ...DRAWN,
      root: {
        alone: null,
        start: 0,
        kids: [part(0, [part(0, [part(0, [{ ...LEAF, gate: 1 }])])])],
      },
      words: [],
      entry: 3,
      until: 0,
    },
  ],
  // Ten visits a round, sent back five times: the task fails at the visit limit.
  [
    {
      ...DRAWN,
      root: {
        alone: true,
        start: 0,
        kids: [
          part(1, [
            LEAF,
            { ...LEAF, wait: true },
            part(0, [LEAF, LEAF, part(0, [LEAF, LEAF, LEAF])]),
          ]),
        ],
      },
      words: ["redo", "redo", "redo", "redo", "redo"],
    },
  ],
];

// The blueprint a drawn shape stands for, inside the profile: names are unique, an edge stays in
// its scope, no scope stage has a worker of a scope around it and the foreman stays in the root.
/** @param {ScopeRun["root"]} root @returns {{ blueprint: Mapping, placed: Record<string, Placed> }} */
function build(root) {
  /** @type {Record<string, Placed>} */
  const placed = {};
  let count = 0;
  // `left` is what the nearest scope around says of unattended.
  /** @param {ScopeRun["root"]} scope @param {string[]} staff @param {string | null} parent @param {boolean} left @returns {Mapping} */
  const scopeOf = (scope, staff, parent, left) => {
    const names = scope.kids.map(() => `s${++count}`);
    const lead = staff.at(-1) ?? "lead";
    /** @type {Mapping} */
    const stages = {};
    for (const [index, kid] of scope.kids.entries()) {
      const name = names[index] ?? "";
      const next = names[index + 1] ?? "end";
      const free = WORKERS.filter((worker) => !staff.includes(worker));
      const inside = parent === null ? ["lead", ...WORKERS] : [lead, lead, ...WORKERS];
      const pool = kid.kids === null ? inside : free;
      const worker = pool[kid.worker % pool.length] ?? "";
      const nested = kid.kids !== null;
      placed[name] = {
        parent,
        worker,
        own: kid.own && !kid.wait,
        folder: kid.folder && !kid.wait,
        wait: kid.wait,
        // A leaf that waits says nothing of it itself.
        alone: (kid.wait ? null : kid.alone) ?? left,
        nested,
        depth: staff.length,
      };
      const when = kid.gate === 2 ? { when: "A review is due." } : {};
      const review = { review: { prompt: "Good?", ...when, outputs: "go | redo" } };
      const judged = [
        { stage: names[kid.back % (index + 1)], when: "The reviewer answered redo." },
        { stage: next, when: "The reviewer answered go." },
        ...(kid.gate === 2 ? [{ stage: next, when: "No review was given." }] : []),
      ];
      const told = kid.alone !== null && { unattended: kid.alone };
      const asked = kid.wait
        ? { wait: "merged" }
        : {
            ...(kid.own && { contextWindow: "own" }),
            ...(kid.folder && { folder: "own" }),
            ...told,
          };
      const body =
        kid.kids === null
          ? { prompt: `Do ${name}.` }
          : scopeOf({ ...kid, kids: kid.kids }, [...staff, worker], name, kid.alone ?? left);
      const extension = Object.keys(asked).length > 0 && { [EXTENSION]: asked };
      const gated = kid.gate === 0 ? { to: next } : { gates: review, to: judged };
      stages[name] = { worker, ...body, ...extension, ...gated };
    }
    const begin = { stage: names[0], when: "Begin." };
    const skip = { stage: names.at(-1), when: "Skip ahead." };
    const to = [names[0], [begin], [skip, begin]][scope.start];
    return { start: { to }, stages };
  };
  const says = root.alone !== null && { [EXTENSION]: { unattended: root.alone } };
  const body = scopeOf(root, ["lead"], null, root.alone ?? false);
  return { blueprint: { worker: "lead", ...says, ...body }, placed };
}

// A turn that depends on its input alone, so a call made again after a restart answers alike. It
// takes one turn of the event loop, so a host closed right after a request leaves a call open.
/** @param {number} bias @returns {TurnScript} */
const answering = (bias) => async (x) => {
  await turns();
  if (x.kind === "work") return { text: `${x.stage} ${x.visit}` };
  const said = x.answers.review?.text;
  if (x.prompt.startsWith("The reviewer")) return { yes: x.prompt.endsWith(` ${said}.`) };
  if (x.prompt === "No review was given.") return { yes: said === undefined };
  if (x.prompt === "Begin.") return { yes: true };
  return { yes: (x.visit + bias) % (x.prompt === "Skip ahead." ? 2 : 3) !== 0 };
};

// Run one task to its end, answering its gates in order with the drawn words and then with go.
// After each event whose number `cut` accepts the host is closed and opened again, as after a
// crash between two commits, with the call that event requested still open: the snapshot must
// be the one from before.
/** @param {string} home @param {JsonObject} command @param {ScopeRun} run @param {(seq: number) => boolean} cut */
async function play(home, command, run, cut) {
  const wired = wiring(answering(run.bias));
  Object.assign(wired.turn, { folders: true });
  let human = {};
  let api = await open({ ...wired, home, human });
  try {
    const { id } = await api.send(command);
    /** @type {TaskEvent[]} */
    const events = [];
    let reopened = 0;
    for (let now = await api.read(id); ; now = await api.read(id)) {
      const gates = events.filter((event) => event.type === "gate.opened").length;
      if (events.length < now.seq || now.status === "running") {
        const feed = api.watch(id, events.length)[Symbol.asyncIterator]();
        const { value: event } = await feed.next();
        await feed.return?.();
        assert.ok(event && "seq" in event);
        events.push(event);
        if (!cut(events.length)) continue;
        await turns();
        const before = await api.read(id);
        await api.close();
        human = {};
        api = await open({ ...wired, home, human });
        assert.deepEqual(
          await api.read(id),
          before,
          `the snapshot after reopening at ${event.seq}`,
        );
        reopened += 1;
      } else if (now.gate !== undefined) {
        const text = run.words[gates - 1] ?? "go";
        const key = `answer-${now.gate.id}`;
        await api.send({ kind: "answer", key, id, gate: now.gate.id, text }, human);
      } else return { id, events, calls: wired.calls, snapshot: now, reopened };
    }
  } finally {
    await api.close();
  }
}

// Fold the journal through the reducer with the compiled plan: an event the reducer did not
// announce is the next input, every record it emits is the next event, and each request it
// leaves pending is the call the function received.
/** @param {Plan} plan @param {Awaited<ReturnType<typeof play>>} played */
function replay(plan, { id, events, calls, snapshot }) {
  /** @type {TaskState | null} */
  let state = null;
  /** @type {EngineRecord[]} */
  let expected = [];
  for (const { type, data, seq } of events) {
    if (expected.length === 0) {
      const input = /** @type {EngineInput} */ ({ type, id, data });
      const step = reduce(plan, state, input);
      ({ state, records: expected } = step);
      const call = calls.find(({ effect }) => effect === step.request?.effect);
      if (step.request !== null && step.request.kind !== "workspace") {
        assert.ok(call, `the pending call of event ${seq} was made`);
        // The function of a wait is not told by which name it was called.
        const { kind, ...rest } = step.request;
        const { name: _name, ...wait } = { name: "", ...rest };
        const asked = kind === "wait" ? wait : step.request;
        const shown = Object.fromEntries(Object.keys(asked).map((key) => [key, call[key]]));
        assert.deepEqual(shown, asked, `replay leaves the call that was pending at ${seq}`);
      }
    }
    const record = expected.shift();
    const announced = { type: record?.type, data: { ...record?.data, at: data.at } };
    assert.deepEqual(announced, { type, data }, `event ${seq} replays`);
  }
  assert.deepEqual(expected, [], "the journal holds every record the reducer emitted");
  const { status, stage, output = null, error = null } = snapshot;
  assert.deepEqual(
    [state?.status, state?.stage, state?.output, state?.error, events.length],
    [status, stage ?? null, output, error, snapshot.seq],
    "replay gives the state the host shows",
  );
}

// Who works or judges at a place and in which session, read from the generated blueprint: the
// worker of the scope around the place judges, every worker does all it does in one session, and
// a leaf that asks for a context window or a folder of its own has a session of its own.
/** @param {Record<string, Placed>} placed @param {string} id @param {{ stage: string, around: string | null, kind: unknown }} at */
function staffOf(placed, id, { stage, around, kind }) {
  const lead = around === null ? "lead" : placed[around]?.worker;
  if (kind === "judge") return [lead, `${id}/worker/${lead}`];
  const { worker, own, folder, wait } = placed[stage] ?? {};
  if (wait) return [undefined, undefined];
  return [worker, own || folder ? `${id}/${stage}` : `${id}/worker/${worker}`];
}

// The input of a call has what its requested record names, and no call input names a scope. Work
// of a leaf in a folder of its own is told so, and no other call.
/** @param {JsonObject[]} calls @param {JsonObject} requested @param {boolean} apart @param {boolean} left @param {string} at */
function sameCall(calls, requested, apart, left, at) {
  assert.ok(requested.kind !== "wait" || requested.wait === "merged", at);
  const call = calls.find((made) => made.effect === requested.effect);
  assert.ok(call && !("scope" in call), `${at}: the call was made, and without scope`);
  // The input of a function of the host names neither its kind nor a worker.
  const named = requested.kind === "wait" ? [] : ["kind", "worker", "session"];
  for (const field of ["stage", "visit", ...named]) {
    assert.deepEqual(call[field], requested[field], `${at}: ${field} of the call`);
  }
  assert.deepEqual([call.folder, "folder" in call], [apart ? "own" : undefined, apart], at);
  const told = [left ? true : undefined, left];
  assert.deepEqual([call.unattended, "unattended" in call], told, `${at}: the nearest word counts`);
}

// What one record says of its stage: a leaf is entered and a scope stage is left, and work and
// judgment are staffed as the blueprint says, in the record and in the input of the call.
/** @param {Awaited<ReturnType<typeof play>>} played @param {Record<string, Placed>} placed @param {TaskEvent} event @param {string | null} around @param {Set<string>} seen */
function staffed({ id, calls }, placed, { type, data, seq }, around, seen) {
  const at = `event ${seq} ${type}`;
  const stage = String(data.stage);
  if (type === "entered") assert.equal(placed[stage]?.nested, false, `${at} is at a leaf`);
  if (type === "exited") assert.equal(placed[stage]?.nested, true, `${at} leaves a scope stage`);
  if (type !== "entered" && type !== "requested") return;
  const kind = type === "entered" ? "work" : data.kind;
  const expected = staffOf(placed, id, { stage, around, kind });
  assert.deepEqual([data.worker, data.session], expected, `${at} has its worker and session`);
  const apart = kind === "work" && placed[stage]?.folder === true;
  const left = kind === "work" && placed[stage]?.alone === true;
  if (left) seen.add("a turn that is unattended");
  if (type === "requested" && kind === "wait") seen.add("a stage that waits");
  if (type === "requested") sameCall(calls, data, apart, left, at);
}

// The scope whose start the task is at after a record, null for the root: a start command or
// an edge that names a scope stage puts the task at the start of that scope.
/** @param {Record<string, Placed>} placed @param {TaskEvent} event @param {string | null} opening */
function openingAfter(placed, { type, data }, opening) {
  if (type !== "started" && type !== "routed") return opening;
  const target = String(type === "started" ? data.stage : data.to);
  if (placed[target]?.nested) return target;
  return type === "started" ? null : opening;
}

// Hold every record and call to the generated blueprint: the scope a place is inside, who works
// and who judges there and in which session, and the visit number, which rises by one with each
// leaf entered and each scope left and by nothing else.
/** @param {Awaited<ReturnType<typeof play>>} played @param {Record<string, Placed>} placed @param {Set<string>} seen */
function follow(played, placed, seen) {
  let visit = 0;
  /** @type {string | null} */
  let opening = null;
  for (const event of played.events) {
    const { type, data, seq } = event;
    const at = `event ${seq} ${type}`;
    if (PLACELESS.includes(type)) assert.ok(!("scope" in data), `${at} carries no scope`);
    else {
      if (type === "entered" || type === "exited") visit += 1;
      assert.equal(data.visit, visit, `${at} has the visit counted so far`);
      const stage = String(data.stage ?? data.from);
      const around = stage === "start" ? opening : (placed[stage]?.parent ?? null);
      assert.equal(data.scope ?? null, around, `${at} names the scope directly around its place`);
      staffed(played, placed, event, around, seen);
      if (type === "exited") seen.add(`left a scope at depth ${placed[stage]?.depth}`);
      // An edge of a start leads to a stage directly inside the scope that start belongs to.
      if (type === "routed" && stage === "start") {
        assert.equal(placed[String(data.to)]?.parent ?? null, opening, `${at} stays in its scope`);
      }
    }
    opening = openingAfter(placed, event, opening);
  }
}

/** @param {Awaited<ReturnType<typeof play>>} played */
function outline({ id, events }) {
  return events.map(({ type, data }) => {
    const effect = data.effect === undefined ? null : String(data.effect).replace(id, "TASK");
    return [type, data.stage ?? null, data.visit ?? null, data.scope ?? null, effect];
  });
}

await test("generated blueprints with scopes replay, staff and count as the packet says, also when reopened between any two commits", async () => {
  const base = await scratch();
  /** @type {Set<string>} */
  const seen = new Set();
  await fc.assert(
    fc.asyncProperty(runArb, async (run) => {
      const { blueprint, placed } = build(run.root);
      const yaml = stringify({ ...HEAD, repositories: [], blueprint });
      const dir = await factory(base, yaml, STAFF);
      const names = Object.keys(placed);
      const pick = (/** @type {number | null} */ n) =>
        n === null ? undefined : names[n % names.length];
      const command = { kind: "start", key: "run", dir, request: "r", stage: pick(run.entry) };
      const fields = { ...command, until: pick(run.until) };
      const home = () => mkdtemp(join(base, "home-"));
      const whole = await play(await home(), fields, run, () => false);
      replay((await compile(dir)).plan, whole);
      follow(whole, placed, seen);
      assert.deepEqual(firstInputs(whole.calls, whole.events), whole.calls);
      // Reopened after every event, which is at and inside every commit; then at one drawn place.
      const cuts = [
        () => true,
        (/** @type {number} */ seq) => seq === 1 + (run.cut % whole.events.length),
      ];
      for (const cut of cuts) {
        const broken = await play(await home(), fields, run, cut);
        assert.deepEqual(outline(broken), outline(whole), "the same events as uninterrupted");
        assert.ok(broken.reopened > 0);
        const inputs = firstInputs(broken.calls, broken.events);
        if (broken.calls.length > inputs.length) seen.add("a call made again after reopening");
      }
      seen.add(`ended ${whole.snapshot.status}`);
      if (command.stage !== undefined && placed[command.stage]?.parent) seen.add("entered inside");
      if (fields.until !== undefined && whole.snapshot.stage === fields.until) seen.add("until");
      if (whole.events.some((event) => event.type === "gate.answered" && event.data.scope))
        seen.add("a gate inside a scope");
    }),
    { ...settings(40), examples: EVERY_CASE },
  );
  assert.deepEqual([...seen].toSorted(), [
    "a call made again after reopening",
    "a gate inside a scope",
    "a stage that waits",
    "a turn that is unattended",
    "ended completed",
    "ended failed",
    "entered inside",
    "left a scope at depth 1",
    "left a scope at depth 2",
    "left a scope at depth 3",
    "until",
  ]);
});
