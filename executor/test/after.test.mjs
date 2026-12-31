// A step after the worker (API.md, DECISIONS.md 24): a function of the host that a leaf names,
// called on each of its visits once the turn has returned, whose text stands beside the turn's in
// the result of the visit as `added`. The step before the worker is built alike: before.test.mjs.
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

const HEAD = `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
`;
// make has both steps. show has none, a gate, and edges the lead judges.
/** @param {string} [extension] @param {string} [to] Where make leads. @returns {string} */
const flow = (
  extension = "{before: notes, after: tests}",
  to = "show",
) => `${HEAD}  start: {to: make}
  stages:
    make:
      worker: maker
      prompt: Make it.
      ${EXTENSION}: ${extension}
      to: ${to}
    show:
      worker: lead
      prompt: Show it.
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: make, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`;
// Two leaves with steps in a part, whose gate and edges the lead judges once it was left.
const PART = `${HEAD}  start: {to: part}
  stages:
    part:
      worker: maker
      start: {to: first}
      stages:
        first: {worker: maker, prompt: Begin., ${EXTENSION}: {after: tests}, to: second}
        second: {worker: maker, prompt: Go on., ${EXTENSION}: {before: notes, after: tests}, to: end}
      gates:
        maybe: {prompt: Good?, when: A look is due., outputs: go}
      to: [{stage: last, when: Always.}]
    last: {worker: lead, prompt: End it., to: end}
`;
const MAKE = `factory.yaml.blueprint.stages.make.${EXTENSION}`;

/** @param {(input: TrustedInput & { text: string }) => unknown} answer @param {string} [version] @returns {TrustedFunction} */
function stepOf(answer, version = "1") {
  /** @param {JsonObject} input @param {AbortSignal} signal @param {Report} report */
  const fn = async (input, signal, report) =>
    answer(/** @type {TrustedInput & { text: string }} */ ({ ...input, signal, report }));
  return Object.assign(fn, { version });
}

// The wiring of support.mjs with a step after the worker, all of whose inputs lie in one list.
/** @param {(input: TrustedInput & { text: string }) => unknown} [answer] @param {TurnScript} [script] */
function wire(answer = (x) => ({ text: `tested ${x.visit}` }), script = undefined) {
  const wired = wiring(script);
  const tests = stepOf((x) => {
    const { signal: _signal, report: _report, ...input } = x;
    wired.calls.push(input);
    return answer(x);
  });
  return { ...wired, after: { tests } };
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

/** @param {Api} api @param {object} human @param {string} id @param {string} text */
async function reply(api, human, id, text) {
  const { gate, seq } = await api.read(id);
  await api.send({ kind: "answer", key: `${gate?.id}`, id, gate: gate?.id, text }, human);
  return until(api, id, seq);
}

/** @param {JsonObject[]} calls The calls of steps after a worker: they alone have a text. */
const tested = (calls) => calls.filter((call) => "text" in call);

/** @param {TaskEvent[]} events @returns {[string, JsonObject][]} */
const plain = (events) =>
  events.map(({ type, data: { at: _at, elapsed: _elapsed, bytes: _bytes, ...data } }) => [
    type,
    data,
  ]);

await test("a visit with both steps leaves exactly these events", async (t) => {
  const { api, root } = await boot(t, wire());
  const { id } = await api.send(start(await factory(root, flow())));
  const events = await until(api, id);
  const place = { stage: "make", visit: 1 };
  const session = { worker: "maker", session: `${id}/worker/maker` };
  const [notes, work, tests] = [`${id}.1`, `${id}.2`, `${id}.3`];
  assert.deepEqual(plain(events.filter(({ data }) => data.visit === 1)), [
    ["entered", { ...place, ...session }],
    ["requested", { effect: notes, kind: "before", ...place, before: "notes" }],
    [
      "returned",
      { effect: notes, text: "notes 1", binding: "before:notes@1", kind: "before", ...place },
    ],
    ["requested", { effect: work, kind: "work", ...place, ...session, on: "work", index: 0 }],
    [
      "returned",
      { effect: work, text: "make 1", usage: null, binding: "turn@1", kind: "work", ...place },
    ],
    ["requested", { effect: tests, kind: "after", ...place, after: "tests" }],
    [
      "returned",
      { effect: tests, text: "tested 1", binding: "after:tests@1", kind: "after", ...place },
    ],
    ["routed", { from: "make", to: "show", edge: 0, visit: 1 }],
  ]);
  const measured = events.find(({ data }) => data.effect === tests && "elapsed" in data);
  assert.equal(typeof measured?.data.elapsed, "number");
});

await test("the step gets what the turn of its visit got and the text it returned, on a first visit and on a return", async (t) => {
  const wired = wire();
  const { api, human, root } = await boot(t, wired);
  const { id } = await api.send(start(await factory(root, flow())));
  await until(api, id);
  const common = { task: id, request: "do it", dir: null, stage: "make" };
  assert.deepEqual(wired.calls[2], {
    ...common,
    effect: `${id}.3`,
    visit: 1,
    results: {},
    previous: null,
    answers: {},
    text: "make 1",
  });
  await reply(api, human, id, "redo");
  const answers = { review: { text: "redo", note: null } };
  assert.deepEqual(tested(wired.calls)[1], {
    ...common,
    effect: tested(wired.calls)[1]?.effect,
    visit: 3,
    results: {
      make: { visit: 1, text: "make 1", added: "tested 1", answers: {} },
      show: { visit: 2, text: "show 2", answers },
    },
    previous: "show 2",
    answers,
    text: "make 3",
  });
});

/** @param {JsonObject[]} calls @param {number} from */
const carried = (calls, from) =>
  calls.slice(from).map((x) => [x.kind ?? ("text" in x ? "after" : "before"), x.previous, x.added]);

await test("what the step added stands beside the text wherever that goes, until a visit adds nothing", async (t) => {
  const again = "\n        - {stage: make, when: Again.}\n        - {stage: show, when: Always.}";
  const wired = wire(undefined, (x) => (x.prompt === "Always." ? { yes: true } : undefined));
  const { api, human, root } = await boot(t, wired);
  // The first judgment of make and the second one, the turn of show, and the judge of show.
  const { id } = await api.send(start(await factory(root, flow(undefined, again))));
  await until(api, id);
  await reply(api, human, id, "redo");
  const added = ["make 1", "tested 1"];
  assert.deepEqual(carried(wired.calls, 0), [
    ["before", null, undefined],
    ["work", null, undefined],
    ["after", null, undefined],
    ["judge", ...added],
    ["judge", ...added],
    ["work", ...added],
    // show has no step after its worker: its text goes on alone.
    ["judge", "show 2", undefined],
    ["before", "show 2", undefined],
    ["work", "show 2", undefined],
    ["after", "show 2", undefined],
    ["judge", "make 3", "tested 3"],
    ["judge", "make 3", "tested 3"],
    ["work", "make 3", "tested 3"],
  ]);
  assert.ok(wired.calls.every((call) => call.added !== undefined || !("added" in call)));
  const { results } = /** @type {{ results: Record<string, StageResult> }} */ (wired.calls.at(-1));
  assert.equal(
    JSON.stringify(results.make),
    '{"visit":3,"text":"make 3","added":"tested 3","answers":{}}',
  );
  assert.equal("added" in (results.show ?? {}), false);
  assert.match(Object.keys(wired.calls.at(-1) ?? {}).join(" "), / prompt previous added answers$/);
  // It completes at a stage that added nothing.
  const events = await reply(api, human, id, "go");
  assert.equal("added" in (events.at(-1)?.data ?? {}), false);
  assert.equal("added" in (await api.read(id)), false);
});

await test("the steps of the next visit of a stage get what its last one added", async (t) => {
  const to = "\n        - {stage: make, when: Again.}\n        - {stage: end, when: Always.}";
  const wired = wire(undefined, (x) =>
    x.kind === "judge" ? { yes: x.visit === 1 || x.prompt === "Always." } : undefined,
  );
  const { api, root } = await boot(t, wired);
  const { id } = await api.send(start(await factory(root, flow(undefined, to))));
  await until(api, id);
  const added = ["make 1", "tested 1"];
  assert.deepEqual(carried(wired.calls, 4).slice(0, 3), [
    ["before", ...added],
    ["work", ...added],
    ["after", ...added],
  ]);
  const { output, added: left } = await api.read(id);
  assert.deepEqual([output, left], ["make 2", "tested 2"]);
});

await test("an empty text is added and not left out", async (t) => {
  const wired = wire(
    () => ({ text: "" }),
    (x) => (x.kind === "judge" ? { yes: true } : undefined),
  );
  const { api, root } = await boot(t, wired);
  const yaml = flow("{after: tests}", "[{stage: end, when: Always.}]");
  const { id } = await api.send(start(await factory(root, yaml)));
  const { at: _at, ...completed } = (await until(api, id)).at(-1)?.data ?? {};
  assert.deepEqual(completed, { output: "make 1", added: "" });
  assert.equal((await api.read(id)).added, "");
  assert.deepEqual(carried(wired.calls, 2), [["judge", "make 1", ""]]);
});

await test("what was added inside a scope leaves it with the text", async (t) => {
  const wired = wire(undefined, (x) =>
    x.kind === "judge" ? { yes: x.prompt === "Always." } : undefined,
  );
  const { api, root } = await boot(t, wired);
  const { id } = await api.send(start(await factory(root, PART)));
  const events = await until(api, id);
  const first = { visit: 1, text: "first 1", added: "tested 1", answers: {} };
  assert.deepEqual(tested(wired.calls)[1], {
    effect: `${id}.5`,
    task: id,
    request: "do it",
    dir: null,
    stage: "second",
    visit: 2,
    results: { first },
    previous: "first 1",
    added: "tested 1",
    answers: {},
    text: "second 2",
  });
  assert.deepEqual(carried(wired.calls, 5), [
    ["judge", "second 2", "tested 2"],
    ["judge", "second 2", "tested 2"],
    ["work", "second 2", "tested 2"],
  ]);
  const left = { text: "second 2", added: "tested 2", answers: {} };
  assert.deepEqual(wired.calls.at(-1)?.results, {
    first,
    second: { visit: 2, ...left },
    part: { visit: 3, ...left },
  });
  assert.equal("added" in (events.at(-1)?.data ?? {}), false, "gone after the last stage");
  // A task that stops when the part is left completes with both.
  const stopped = await api.send({ ...start(await factory(root, PART), "stop"), until: "part" });
  const { at: _at, ...completed } = (await until(api, stopped.id)).at(-1)?.data ?? {};
  assert.deepEqual(completed, { output: "second 2", added: "tested 2" });
});

await test("a task that stops at the stage, and one that continues it, have what was added", async (t) => {
  const wired = wire();
  const { api, human, root } = await boot(t, wired);
  const dir = await factory(root, flow());
  const first = await api.send({ ...start(dir), until: "make" });
  const events = await until(api, first.id);
  const { at: _at, ...completed } = events.at(-1)?.data ?? {};
  assert.deepEqual(completed, { output: "make 1", added: "tested 1" });
  const { output, added } = await api.read(first.id);
  assert.deepEqual([output, added], ["make 1", "tested 1"]);

  const calls = wired.calls.length;
  const next = await api.send({ ...start(dir, "next"), from: first.id });
  const [started] = await until(api, next.id);
  const results = { make: { visit: 0, text: "make 1", added: "tested 1", answers: {} } };
  const inherited = /** @type {Inherited | undefined} */ (started?.data.inherited);
  assert.deepEqual(inherited?.results, results);
  assert.deepEqual(carried(wired.calls, calls), [
    ["before", "make 1", "tested 1"],
    ["work", "make 1", "tested 1"],
    ["after", "make 1", "tested 1"],
    ["work", "make 1", "tested 1"],
  ]);
  assert.deepEqual(tested(wired.calls).at(-1)?.results, results);
  await api.send({ kind: "cancel", key: "stop", id: next.id }, human);
});

await test("a visit that adds nothing leaves nothing of what an earlier one of its stage added", async (t) => {
  const wired = wire();
  const { api, root } = await boot(t, wired);
  const first = await api.send({ ...start(await factory(root, flow())), until: "make" });
  await until(api, first.id);
  // The corrected factory has the stage without the step after its worker.
  const corrected = await factory(root, flow("{before: notes}"));
  const next = await api.send({ ...start(corrected, "next"), from: first.id });
  await until(api, next.id);
  const { previous, results, ...shown } = wired.calls.at(-1) ?? {};
  assert.deepEqual([previous, "added" in shown], ["make 1", false]);
  assert.deepEqual(results, { make: { visit: 1, text: "make 1", answers: {} } });
});

await test("a step is looked up among those of its own kind, also when both have one name", async (t) => {
  const wired = wire();
  const { api, root } = await boot(t, {
    ...wired,
    before: { both: stepOf(() => ({ text: "from before" })) },
    after: { both: stepOf(() => ({ text: "from after" })) },
  });
  const yaml = flow("{before: both, after: both}");
  const { id } = await api.send({ ...start(await factory(root, yaml)), until: "make" });
  await until(api, id);
  assert.equal(wired.calls[0]?.prepared, "from before");
  assert.equal((await api.read(id)).added, "from after");
});

/** @param {string} [code] */
const reject = (code) => () => {
  throw Object.assign(new Error("no runner"), { code });
};

await test("a step that rejects or returns no text fails the task, and nothing that follows is asked for", async (t) => {
  /** @type {[() => unknown, FaultCode, RegExp][]} */
  const wrong = [
    [reject(), "worker", /^no runner$/],
    [reject("check"), "worker", /^no runner$/],
    [reject("uncertain"), "uncertain", /^no runner$/],
    [reject("timeout"), "timeout", /^no runner$/],
    [() => undefined, "worker", /^the after call returns \{text\}$/],
    [() => ({ ok: true }), "worker", /^the after call returns \{text\}$/],
    [() => ({ ok: false, reason: "bad" }), "worker", /^the after call returns \{text\}$/],
    [() => ({ text: 7 }), "worker", /^the after call returns \{text\}$/],
    [() => "tested", "worker", /^the after call returns \{text\}$/],
  ];
  for (const [answer, code, message] of wrong) {
    const wired = wire(answer);
    const { api, root } = await boot(t, wired);
    const judged = "\n        - {stage: show, when: Always.}";
    const { id } = await api.send(start(await factory(root, flow(undefined, judged))));
    const events = await until(api, id);
    const { status, stage, error, ...rest } = await api.read(id);
    assert.deepEqual([status, stage, error?.code], ["failed", "make", code]);
    assert.match(error?.message ?? "", message);
    assert.deepEqual(rest, { id, seq: events.length }, "no output and nothing added");
    assert.deepEqual(
      events.slice(-2).map(({ type, data }) => [type, data.kind, data.visit]),
      [
        ["requested", "after", 1],
        ["failed", "after", 1],
      ],
    );
    assert.equal(wired.calls.length, 3, "neither a judge nor the next turn was asked");
  }
});

await test("a step nobody bound refuses the start, and one under another version holds the task", async (t) => {
  const wired = wire();
  const first = await boot(t, wired);
  const dir = await factory(first.root, flow());
  const { id } = await first.api.send(start(dir));
  await until(first.api, id);
  await first.api.close();
  const calls = wired.calls.length;
  const other = stepOf(() => ({ text: "" }), "2");
  /** @type {Wiring["after"][]} */
  const bindings = [{ tests: other }, { others: other }, undefined];
  // Under the first an answer makes a call due, and under the others that call is open.
  for (const after of bindings) {
    const { api, human } = await boot(t, { ...wired, after }, first.home);
    const { gate, error } = await api.read(id);
    assert.equal(error?.code, "unbound");
    const now = after !== undefined && "tests" in after ? "2" : "none";
    assert.equal(error?.message, `after tests is pinned at version 1, this host binds ${now}`);
    if (now === "none") {
      await assert.rejects(api.send(start(dir, "next")), (refused) => {
        assert.equal(Object(refused).path, `${MAKE}.after`);
        return refusal("unbound")(refused);
      });
    } else await api.send({ kind: "answer", key: "redo", id, gate: gate?.id, text: "redo" }, human);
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

const DEEP = `${HEAD}  start: {to: group}
  stages:
    group:
      worker: maker
      start: {to: inner}
      stages:
        inner:
          worker: planner
          start: {to: make}
          stages:
            make: {worker: planner, prompt: Make it., ${EXTENSION}: {STEP}, to: end}
          to: end
      to: end
`;
const PLANNER = { planner: "---\ndescription: Plans.\n---\nPlan.\n" };

for (const step of ["before", "after"]) {
  await test(`the path of a step ${step} nobody bound names the scopes around the leaf`, async (t) => {
    const { api, root } = await boot(t, wire());
    const dir = await factory(root, DEEP.replace("STEP", `${step}: ghost`), PLANNER);
    await assert.rejects(api.send(start(dir)), (error) => {
      const make = "factory.yaml.blueprint.stages.group.stages.inner.stages.make";
      assert.equal(Object(error).path, `${make}.${EXTENSION}.${step}`);
      return refusal("unbound")(error);
    });
  });

  await test(`a step ${step} named __proto__ is pinned as any other`, async (t) => {
    const named = (/** @type {string} */ version) => ({
      ...wire(),
      [step]: { ["__proto__"]: stepOf(() => ({ text: "" }), version) },
    });
    const first = await boot(t, named("1"));
    const { id } = await first.api.send(
      start(await factory(first.root, flow(`{${step}: __proto__}`))),
    );
    await until(first.api, id);
    await first.api.close();
    const { api } = await boot(t, named("2"), first.home);
    const { error } = await api.read(id);
    assert.equal(error?.message, `${step} __proto__ is pinned at version 1, this host binds 2`);
  });
}

/** @param {AbortSignal[]} held Takes the signal of each call of the step, which never settles. */
const holding = (held) =>
  wire((x) => {
    held.push(x.signal);
    return new Promise(() => {});
  });
const FAILED = `\n        - {stage: make, when: It failed., ${EXTENSION}: {says: failed}}\n        - {stage: show, when: It passed., ${EXTENSION}: {says: passed}}`;

await test("a step left open by a restart is called again with its effect and input, a recorded one never", async (t) => {
  /** @type {AbortSignal[]} */
  const held = [];
  const one = holding(held);
  const first = await boot(t, one);
  const { id } = await first.api.send(start(await factory(first.root, flow(undefined, FAILED))));
  await soon(() => held.length === 1, "the step is called");
  await first.api.close();
  // Left open: made again. The first line of its result is compared, and a visit begins.
  const two = wire(
    () => ({ text: "failed\nline 3" }),
    (x) => (x.visit === 2 ? new Promise(() => {}) : undefined),
  );
  const second = await boot(t, two, first.home);
  await soon(() => two.calls.length === 3, "the turn of the second visit is called");
  assert.deepEqual(two.calls[0], one.calls[2]);
  assert.deepEqual(carried(two.calls, 0).slice(1), [
    ["before", "make 1", "failed\nline 3"],
    ["work", "make 1", "failed\nline 3"],
  ]);
  await second.api.close();
  const three = wire(() => ({ text: "passed" }));
  const third = await boot(t, three, first.home);
  await until(third.api, id);
  assert.deepEqual(three.calls[0], two.calls[2]);
  assert.deepEqual(
    three.calls.map((call) => call.visit),
    [2, 2, 3],
    "the first visit is not done again, and nobody was asked to judge",
  );
});

await test("a step open while the task is paused is aborted and made again, and then leads on", async (t) => {
  /** @type {AbortSignal[]} */
  const held = [];
  /** @type {((result: unknown) => void)[]} */
  const settle = [];
  const wired = wire((x) => {
    held.push(x.signal);
    return new Promise((resolve) => settle.push(resolve));
  });
  const { api, human, root } = await boot(t, wired);
  const { id } = await api.send(start(await factory(root, flow(undefined, FAILED))));
  await soon(() => held.length === 1, "the step is called");
  await api.send({ kind: "pause", key: "pause", id }, human);
  assert.equal(held[0]?.aborted, true);
  settle[0]?.({ text: "failed" });
  await turns(5);
  assert.deepEqual(
    [held.length, (await api.read(id)).status],
    [1, "running"],
    "what it came to is dropped",
  );
  await api.send({ kind: "resume", key: "resume", id }, human);
  await soon(() => held.length === 2, "the step is called again");
  assert.deepEqual(tested(wired.calls)[1], tested(wired.calls)[0]);
  settle[1]?.({ text: "passed" });
  const events = await until(api, id);
  const ways = events.filter(({ type, data }) => type === "routed" && data.from === "make");
  assert.deepEqual(
    ways.map(({ data }) => [data.to, data.says]),
    [["show", "passed"]],
  );
});

await test("a step that is cancelled, stalls or passes the wall limit ends the task, whatever it answers later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** @type {[string, Partial<Limits>][]} */
  const ends = [
    ["cancel", {}],
    ["stall", { stall: 40 }],
    ["wall", { stall: 100_000, wall: 40 }],
  ];
  for (const [how, limits] of ends) {
    /** @type {{ signal: AbortSignal, settle: (result: unknown) => void }[]} */
    const held = [];
    const wired = wire((x) => new Promise((settle) => held.push({ signal: x.signal, settle })));
    const { api, human, root } = await boot(t, { ...wired, limits });
    const { id } = await api.send(start(await factory(root, flow())));
    await soon(() => held.length === 1, "the step is called");
    if (how === "cancel") await api.send({ kind: "cancel", key: "stop", id }, human);
    else t.mock.timers.tick(40);
    const events = await until(api, id);
    const ended = await api.read(id);
    const expected = how === "cancel" ? ["cancelled", undefined] : ["failed", "timeout"];
    assert.deepEqual([ended.status, ended.error?.code], expected);
    assert.equal(held[0]?.signal.aborted, true);
    held[0]?.settle({ text: "passed" });
    await turns(5);
    assert.deepEqual(await api.read(id), ended, "a late answer changes nothing");
    assert.equal(ended.seq, events.length);
    assert.equal(wired.calls.length, 3);
  }
});

await test("the plan holds the names of the steps only where a leaf has them, in one order", async () => {
  const root = await scratch();
  const text = async (/** @type {string} */ extension) => {
    const yaml =
      extension === "" ? flow("").replace(`      ${EXTENSION}: \n`, "") : flow(extension);
    return JSON.stringify((await compile(await factory(root, yaml))).plan.stages.make);
  };
  const head = '{"worker":"maker","prompt":"Make it.","inputs":null,"outputs":null,';
  const rest = '"gates":[],"to":[{"stage":"show","when":null}]}';
  assert.equal(await text(""), `${head}${rest}`);
  assert.equal(await text("{after: tests}"), `${head}"after":"tests",${rest}`);
  const all = '"before":"notes","after":"tests","contextWindow":"own","folder":"own",';
  assert.equal(
    await text("{folder: own, after: tests, contextWindow: own, before: notes}"),
    `${head}${all}${rest}`,
  );
  for (const extension of [
    "{after: }",
    '{after: " "}',
    "{after: 7}",
    "{after: [tests]}",
    "{after: {run: tests}}",
    "{after: tests, says: failed}",
    "{after: tests, check: }",
    "{check: tests}",
    "{before: notes, check: tests}",
  ]) {
    await assert.rejects(text(extension), (error) => {
      assert.equal(Object(error).path, MAKE, extension);
      // An author who still names a check reads what takes its place.
      assert.match(String(error), /after: NAME/);
      return refusal("unsupported")(error);
    });
  }
});
