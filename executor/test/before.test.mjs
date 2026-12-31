// A step before the worker (API.md, DECISIONS.md 19): a function of the host that a leaf names,
// called on each of its visits before the turn, whose text that turn receives as `prepared`. The
// step after the worker is built alike: after.test.mjs.
// The same step under pause, a restart while it is paused and a crash: pause.test.mjs, crash.test.mjs.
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
  soon,
  start,
  turns,
  until,
  wiring,
} from "./support.mjs";

/** @param {string} extension @returns {string} */
const flow = (extension) => `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
  start: {to: make}
  stages:
    make:
      worker: maker
      prompt: Make it.
      inputs: A request.
      ${EXTENSION}: ${extension}
      to: show
    show:
      worker: lead
      prompt: Show it.
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: make, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`;
const PREPARED = flow("{before: notes, after: sound}");
const MAKE = `factory.yaml.blueprint.stages.make.${EXTENSION}`;

/** @param {(input: TrustedInput) => unknown} answer @param {string} [version] @returns {TrustedFunction} */
function stepOf(answer, version = "1") {
  /** @param {JsonObject} input @param {AbortSignal} signal @param {Report} report */
  const fn = async (input, signal, report) =>
    answer(/** @type {TrustedInput} */ ({ ...input, signal, report }));
  return Object.assign(fn, { version });
}

/** @param {import("node:test").TestContext} t @param {Wiring} wired @param {string} [home] */
async function boot(t, wired, home) {
  const root = await scratch();
  const at = home ?? join(root, "home");
  const human = {};
  const api = await open({ ...wired, home: at, human });
  t.after(() => api.close());
  return { api, human, root, home: at };
}

/** @param {TaskEvent[]} events @param {number} visit */
function visited(events, visit) {
  const own = events.filter(({ type, data }) => data.visit === visit && type !== "routed");
  return own.map(({ type, data: { at: _at, elapsed: _elapsed, bytes: _bytes, ...data } }) => {
    return [type, data];
  });
}

await test("each visit calls the step before its turn, records it as a call and hands its text to that turn", async (t) => {
  const wired = wiring();
  const { api, human, root } = await boot(t, wired);
  const { id } = await api.send(start(await factory(root, PREPARED)));
  await until(api, id);
  const { gate, seq } = await api.read(id);
  const redo = { kind: "answer", key: "redo", id, gate: gate?.id, text: "redo", note: "shorter" };
  await api.send(redo, human);
  await until(api, id, seq);
  const events = [];
  for await (const event of api.watch(id)) {
    if ("seq" in event) events.push(event);
    if (event.type === "gate.opened" && event.data.visit === 4) break;
  }
  const place = { stage: "make", visit: 1 };
  const session = { worker: "maker", session: `${id}/worker/maker` };
  const [step, work, after] = [`${id}.1`, `${id}.2`, `${id}.3`];
  assert.deepEqual(visited(events, 1), [
    ["entered", { ...place, ...session }],
    ["requested", { effect: step, kind: "before", ...place, before: "notes" }],
    [
      "returned",
      { effect: step, text: "notes 1", binding: "before:notes@1", kind: "before", ...place },
    ],
    ["requested", { effect: work, kind: "work", ...place, ...session, on: "work", index: 0 }],
    [
      "returned",
      { effect: work, text: "make 1", usage: null, binding: "turn@1", kind: "work", ...place },
    ],
    ["requested", { effect: after, kind: "after", ...place, after: "sound" }],
    [
      "returned",
      { effect: after, text: "sound 1", binding: "after:sound@1", kind: "after", ...place },
    ],
  ]);
  const measured = events.find(({ data }) => data.effect === step && "elapsed" in data);
  assert.equal(typeof measured?.data.elapsed, "number");

  // What the step receives: what a turn receives of the task, and nothing of the worker.
  const common = { task: id, request: "do it", dir: null };
  const first = { effect: step, ...common, ...place, results: {}, previous: null, answers: {} };
  assert.deepEqual(wired.calls[0], first);
  const again = wired.calls.filter((call) => call.visit === 3 && call.stage === "make");
  const said = { review: { text: "redo", note: "shorter" } };
  const results = {
    make: { visit: 1, text: "make 1", added: "sound 1", answers: {} },
    show: { visit: 2, text: "show 2", answers: said },
  };
  assert.deepEqual(again[0], {
    ...first,
    effect: again[0]?.effect,
    visit: 3,
    results,
    previous: "show 2",
    answers: said,
  });
  // The text of a visit goes to the turn of that visit, and no other call has the field.
  assert.deepEqual(
    wired.calls.filter((call) => "prepared" in call).map((x) => [x.kind, x.visit, x.prepared]),
    [
      ["work", 1, "notes 1"],
      ["work", 3, "notes 3"],
    ],
  );
});

await test("an empty text is a text, and a leaf may name this step alone", async (t) => {
  const wired = wiring();
  const { api, root } = await boot(t, {
    ...wired,
    before: { notes: stepOf(() => ({ text: "" })) },
  });
  const { id } = await api.send(start(await factory(root, flow("{before: notes}"))));
  await until(api, id);
  assert.deepEqual(
    wired.calls.map((call) => [call.kind, call.stage, call.prepared]),
    [
      ["work", "make", ""],
      ["work", "show", undefined],
    ],
  );
});

/** @param {string} [code] */
const reject = (code) => () => {
  throw Object.assign(new Error("no notes"), { code });
};

await test("a step that rejects or returns no text fails the task before the turn is asked for", async (t) => {
  /** @type {[() => unknown, FaultCode, RegExp][]} */
  const wrong = [
    [reject(), "worker", /^no notes$/],
    [reject("ENOENT"), "worker", /^no notes$/],
    [reject("uncertain"), "uncertain", /^no notes$/],
    [() => undefined, "worker", /^the before call returns \{text\}/],
    [() => ({ text: 7 }), "worker", /^the before call returns \{text\}/],
    [() => ({ ok: true }), "worker", /^the before call returns \{text\}/],
    [() => "notes", "worker", /^the before call returns \{text\}/],
  ];
  const wired = wiring();
  for (const [answer, code, message] of wrong) {
    const { api, root } = await boot(t, { ...wired, before: { notes: stepOf(answer) } });
    const { id } = await api.send(start(await factory(root, PREPARED)));
    const events = await until(api, id);
    const { status, stage, error } = await api.read(id);
    assert.deepEqual([status, stage, error?.code], ["failed", "make", code]);
    assert.match(error?.message ?? "", message);
    assert.deepEqual(
      events.slice(-2).map(({ type, data }) => [type, data.kind, data.visit]),
      [
        ["requested", "before", 1],
        ["failed", "before", 1],
      ],
    );
  }
  assert.deepEqual(wired.calls, [], "no turn was asked for");
});

await test("a step nobody bound refuses the start", async (t) => {
  const wired = wiring();
  const { api, root } = await boot(t, { ...wired, before: undefined });
  const dir = await factory(root, PREPARED);
  /** @type {Wiring["before"][]} */
  const bindings = [undefined, {}, { other: stepOf(() => ({ text: "" })) }];
  for (const before of bindings) {
    const host = before === undefined ? { api } : await boot(t, { ...wired, before });
    await assert.rejects(host.api.send(start(dir)), (error) => {
      assert.equal(Object(error).path, `${MAKE}.before`);
      return refusal("unbound")(error);
    });
    await turns(3);
    assert.equal(await Promise.race([host.api.watch(null).next(), turns(3)]), undefined);
  }
  assert.deepEqual(wired.calls, []);
});

await test("a step under another version holds the task until the pinned one is back", async (t) => {
  const wired = wiring();
  const first = await boot(t, wired);
  const { id } = await first.api.send(start(await factory(first.root, PREPARED)));
  await until(first.api, id);
  await first.api.close();
  const calls = wired.calls.length;
  // Under the first an answer makes a call due, and under the second that call is open.
  for (const before of [{ notes: stepOf(() => ({ text: "" }), "2") }, undefined]) {
    const { api, human } = await boot(t, { ...wired, before }, first.home);
    const { gate, error } = await api.read(id);
    assert.equal(error?.code, "unbound");
    assert.match(error?.message ?? "", /^before notes is pinned at version 1/);
    if (before)
      await api.send({ kind: "answer", key: "redo", id, gate: gate?.id, text: "redo" }, human);
    await turns(10);
    const held = await api.read(id);
    assert.deepEqual([held.status, held.error?.code], ["running", "unbound"]);
    assert.equal(wired.calls.length, calls, "a held task calls nothing");
    await api.close();
  }
  const { api } = await boot(t, wired, first.home);
  const { seq } = await api.read(id);
  assert.equal((await until(api, id, seq)).at(-1)?.type, "gate.opened");
});

await test("a step left open by a restart is called again with its effect and input, a recorded one never", async (t) => {
  const wired = wiring((x) => (x.stage === "make" ? new Promise(() => {}) : undefined));
  /** @type {JsonObject[]} */
  const called = [];
  /** @param {unknown} result */
  const step = (result) => ({
    notes: stepOf(({ signal: _signal, report: _report, ...input }) => {
      called.push(input);
      return result;
    }),
  });
  const first = await boot(t, { ...wired, before: step(new Promise(() => {})) });
  const { id } = await first.api.send(start(await factory(first.root, PREPARED)));
  await soon(() => called.length === 1, "the step is called");
  await first.api.close();
  // Left open: made again. Its result is recorded, and then the turn is what is left open.
  const second = await boot(t, { ...wired, before: step({ text: "found" }) }, first.home);
  await soon(() => wired.calls.length === 1, "the turn is called");
  assert.deepEqual(called[1], called[0]);
  await second.api.close();
  const third = await boot(t, { ...wired, before: step({ text: "other" }) }, first.home);
  await soon(() => wired.calls.length === 2, "the turn is called again");
  assert.deepEqual([called.length, wired.calls[1]], [2, wired.calls[0]]);
  assert.equal(wired.calls[1]?.prepared, "found");
  assert.equal((await third.api.read(id)).status, "running");
});

await test("a step that is cancelled, stalls or passes the wall limit ends the task without a turn", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** @type {[string, Partial<Limits>][]} */
  const ends = [
    ["cancel", {}],
    ["stall", { stall: 40 }],
    ["wall", { stall: 100_000, wall: 40 }],
  ];
  const wired = wiring();
  for (const [how, limits] of ends) {
    /** @type {TrustedInput[]} */
    const held = [];
    const notes = stepOf((x) => {
      held.push(x);
      return new Promise(() => {});
    });
    const { api, human, root } = await boot(t, { ...wired, limits, before: { notes } });
    const { id } = await api.send(start(await factory(root, PREPARED)));
    const feed = api.watch(id);
    await feed.next();
    await soon(() => held.length === 1, "the step is called");
    held[0]?.report({ note: "reading" });
    const seen = [];
    if (how === "cancel") await api.send({ kind: "cancel", key: "stop", id }, human);
    else t.mock.timers.tick(40);
    for await (const item of feed) seen.push(item);
    const { status, error } = await api.read(id);
    const expected = how === "cancel" ? ["cancelled", undefined] : ["failed", "timeout"];
    assert.deepEqual([status, error?.code], expected);
    assert.equal(held[0]?.signal.aborted, true);
    const report = seen.find((item) => item.type === "progress")?.data;
    assert.deepEqual(report, { note: "reading", effect: `${id}.1`, stage: "make", visit: 1 });
  }
  assert.deepEqual(wired.calls, []);
});

await test("a task that enters at a stage or continues another calls the step on its first visit", async (t) => {
  const wired = wiring();
  const { api, human, root } = await boot(t, wired);
  const dir = await factory(root, PREPARED);
  const first = await api.send({ ...start(dir), until: "make", stage: "make" });
  await until(api, first.id);
  const next = await api.send({ ...start(dir, "next"), from: first.id, stage: "make" });
  await until(api, next.id);
  await api.send({ kind: "cancel", key: "stop", id: next.id }, human);
  const [step, work] = wired.calls.filter((call) => call.task === next.id);
  assert.deepEqual(
    [step?.visit, step?.previous, step?.results],
    [1, "make 1", { make: { visit: 0, text: "make 1", added: "sound 1", answers: {} } }],
  );
  assert.deepEqual([work?.kind, work?.prepared, work?.previous], ["work", "notes 1", "make 1"]);
});

await test("the plan holds the name of a step only where a leaf names one, in one order", async () => {
  const root = await scratch();
  const text = async (/** @type {string} */ extension) =>
    JSON.stringify((await compile(await factory(root, flow(extension)))).plan.stages.make);
  const rest = '"gates":[],"to":[{"stage":"show","when":null}]}';
  const head = '{"worker":"maker","prompt":"Make it.","inputs":"A request.","outputs":null';
  assert.equal(await text("{contextWindow: own}"), `${head},"contextWindow":"own",${rest}`);
  assert.equal(await text("{before: notes}"), `${head},"before":"notes",${rest}`);
  const both = `${head},"before":"notes","after":"sound",${rest}`;
  assert.equal(await text("{after: sound, before: notes}"), both);
  assert.equal(await text("{before: notes, after: sound}"), both);
  for (const extension of [
    "{}",
    "[notes]",
    "{before: }",
    '{before: " "}',
    "{before: 7}",
    "{before: [notes]}",
    "{before: {run: notes}}",
    "{before: notes, after: }",
    "{before: notes, check: notes}",
  ]) {
    await assert.rejects(text(extension), (error) => {
      assert.equal(Object(error).path, MAKE, extension);
      return refusal("unsupported")(error);
    });
  }
});
