// Questions of an agent to a person, and unattended, which says that nobody is there (API.md,
// DECISIONS.md 28). In generated plans: engine, ofs and scopes.property.test.mjs.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { EXTENSION, refusal, turns } from "./support.mjs";
import { HEAD, recorded, stage } from "./waiting.mjs";

const PLAIN = `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: make}
  stages:
    make: {worker: maker, prompt: Make it., to: end}
`;
// Everything that can stand around a turn: a step on each side, a gate and an edge that is judged.
const FULL = `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: make}
  stages:
    make:
      worker: maker
      prompt: Make it.
      ${EXTENSION}: {before: notes, after: sound}
      gates: {review: {prompt: Good?, outputs: go | redo}}
      to: [{stage: make, when: The reviewer answered redo.}, {stage: end, when: The reviewer answered go.}]
`;

/** @param {TrustedInput & JsonObject} x @param {string} name @returns {unknown} All but the work. */
function beside(x, name) {
  if (name !== "turn") return { text: `${name} ${x.visit}` };
  return x.kind === "judge" ? { yes: x.prompt.endsWith(`${x.answers.review?.text}.`) } : undefined;
}
/** @param {OpenCall[]} calls */
const kinds = (calls) => calls.map(({ name, input }) => (name === "turn" ? input.kind : name));

await test("two questions of one visit: by the exact events and inputs, each other call made once", async (t) => {
  const { start, call, calls, host, answer, rest, story } = await stage(t, FULL, { auto: beside });
  const id = await start();
  const first = await call(1);
  const { seq } = await host().read(id);
  // The object goes on as it came: in its order, with fields nobody here knows.
  const one = {
    z: [1, { b: null, a: 0 }],
    choices: ["Old", 7],
    question: "Which one?",
    comment: { x: 1 },
  };
  first.settle({ usage: { input: 3, output: 1 }, text: "not looked at", question: one });
  const open = await rest(id);
  const gate = first.input.effect;
  const [, began] = await recorded(host(), id, seq);
  const waits = {
    for: "question",
    who: "person",
    says: "Which one?",
    since: began?.data.at,
    gate,
    question: one,
  };
  assert.deepEqual([open.status, open.gate, open.waits], ["waiting", undefined, waits]);
  assert.equal(JSON.stringify(open.waits?.question), JSON.stringify(one));
  assert.equal(calls.length, 2, "no call is outstanding");

  await answer(id, { text: "The new one", note: "N", by: "user:ana" });
  const again = await call(2);
  const { effect: _first, ...same } = first.input;
  const { effect, asked, ...rested } = again.input;
  assert.deepEqual(rested, same, "the input of the turn that asked");
  assert.notEqual(effect, gate);
  const said = { text: "The new one", note: "N" };
  assert.deepEqual(asked, [{ question: "Which one?", ...said }]);
  again.settle({ question: { question: "And how?" } });
  await rest(id);
  await answer(id, { text: "By hand" });
  const last = await call(3);
  const how = { text: "By hand", note: null };
  assert.deepEqual(last.input, {
    ...first.input,
    effect: last.input.effect,
    asked: [...asked, { question: "And how?", ...how }],
  });
  last.settle({ text: "made" });
  assert.equal((await rest(id)).gate?.name, "review");
  await answer(id, { text: "go" });
  assert.deepEqual([(await rest(id)).status, (await rest(id)).output], ["completed", "made"]);

  const events = await story(id, seq);
  const place = { stage: "make", visit: 1 };
  const waited = (/** @type {string} */ asker, /** @type {string} */ says) => [
    "wait.began",
    { effect: asker, kind: "work", ...place, for: "question", who: "person", says, gate: asker },
  ];
  assert.deepEqual(events.slice(0, 3), [
    [
      "returned",
      { effect: gate, kind: "work", ...place, question: one, usage: { input: 3, output: 1 } },
    ],
    waited(gate, "Which one?"),
    ["wait.answered", { gate, ...said, by: "user:ana", ...place }],
  ]);
  assert.deepEqual(events.slice(4, 7), [
    [
      "returned",
      { effect, kind: "work", ...place, question: { question: "And how?" }, usage: null },
    ],
    waited(String(effect), "And how?"),
    ["wait.answered", { gate: effect, ...how, by: null, ...place }],
  ]);
  const requested = events.flatMap(([type, data]) => (type === "requested" ? [data.kind] : []));
  assert.deepEqual(requested, ["work", "work", "after", "judge", "judge"]);
  assert.deepEqual(kinds(calls), ["notes", "work", "work", "work", "sound", "judge", "judge"]);
  assert.equal(
    events.filter(([type]) => type === "entered").length,
    0,
    "a question counts no visit",
  );
  const answers = { "Which one?": said, "And how?": how, review: { text: "go", note: null } };
  for (const { input } of calls.filter((made) => made.input.kind === "judge")) {
    assert.deepEqual([Object.keys(input.answers), input.answers], [Object.keys(answers), answers]);
    assert.equal("asked" in input, false);
  }
  assert.equal("asked" in (calls[4]?.input ?? {}), false, "nor has the step after it");
});

await test("a return for rework begins with nothing asked", async (t) => {
  const { start, call, calls, answer, rest } = await stage(t, FULL, { auto: beside });
  const id = await start();
  (await call(1)).settle({ question: { question: "Which one?" } });
  await rest(id);
  await answer(id, { text: "This" });
  const { input, settle } = await call(2);
  assert.equal(/** @type {unknown[]} */ (input.asked).length, 1);
  settle({ text: "made" });
  await rest(id);
  await answer(id, { text: "redo" });
  await soonWork(calls, 3);
  const again = calls.filter((made) => made.input.kind === "work").at(-1)?.input;
  assert.deepEqual([again?.visit, "asked" in (again ?? {})], [2, false]);
  const answers = {
    "Which one?": { text: "This", note: null },
    review: { text: "redo", note: null },
  };
  assert.deepEqual(again?.answers, answers);
});

/** @param {OpenCall[]} calls @param {number} count */
async function soonWork(calls, count) {
  const works = () => calls.filter((made) => made.input.kind === "work").length;
  for (let turn = 0; turn < 1000 && works() < count; turn++) await turns();
  assert.equal(works(), count);
}

await test("an open question has no call and no clock, over a restart and a pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const limits = { stall: 40, wall: 40 };
  const { start, call, calls, host, answer, rest, reopen, send } = await stage(t, PLAIN, {
    limits,
  });
  const id = await start();
  const { settle, input } = await call(0);
  settle({ question: { question: "May I?", choices: ["Yes", "No"] } });
  const open = await rest(id);
  t.mock.timers.tick(1_000_000_000);
  assert.deepEqual(await rest(id), open);
  // The home has nothing but this question when it is opened.
  await reopen();
  assert.deepEqual(await rest(id), open);
  const paused = await send("pause", id);
  assert.deepEqual(paused, { ...open, seq: open.seq + 1, paused: true });
  await reopen();
  assert.deepEqual(await rest(id), paused);
  await send("resume", id);
  assert.deepEqual(await rest(id), { ...open, seq: open.seq + 2 });
  assert.equal(calls.length, 1);
  await answer(id, { text: "Yes" });
  const again = await call(1);
  const asked = [{ question: "May I?", text: "Yes", note: null }];
  assert.deepEqual(again.input, { ...input, effect: again.input.effect, asked });
  await reopen();
  assert.deepEqual(
    (await call(2)).input,
    again.input,
    "and what was asked is in the call made again",
  );
  assert.equal((await host().read(id)).status, "running");
});

await test("an answer while paused stands and asks the turn again once it is resumed", async (t) => {
  const { start, call, calls, answer, rest, reopen, send, story } = await stage(t, PLAIN);
  const id = await start();
  (await call(0)).settle({ question: { question: "May I?" } });
  const { seq } = await rest(id);
  await send("pause", id);
  const answered = await answer(id, { text: "Yes" });
  assert.deepEqual(
    [answered.status, answered.paused, answered.waits],
    ["running", true, undefined],
  );
  await reopen();
  assert.deepEqual(await rest(id), answered);
  assert.equal(calls.length, 1);
  await send("resume", id);
  assert.deepEqual((await call(1)).input.asked, [{ question: "May I?", text: "Yes", note: null }]);
  const types = (await story(id, seq)).map(([type]) => type);
  assert.deepEqual(types, ["paused", "wait.answered", "resumed", "requested"]);
});

await test("a question is ended by a cancel, and by no wrong answer", async (t) => {
  const { start, call, calls, host, answer, rest, send } = await stage(t, PLAIN);
  const id = await start();
  (await call(0)).settle({ question: { question: "May I?", choices: ["Yes"] } });
  const open = await rest(id);
  const gate = open.waits?.gate;
  for (const text of ["", " ", "\n\t ", undefined, 7, null, ["Yes"]]) {
    await assert.rejects(answer(id, { text }), refusal("answer"), JSON.stringify(text));
  }
  for (const other of [`${id}.9`, `${gate}.g0`, "question"]) {
    await assert.rejects(answer(id, { gate: other, text: "Yes" }), refusal("conflict"), other);
  }
  const command = { kind: "answer", id, key: "k", gate, text: "Yes" };
  await assert.rejects(host().send(command), refusal("forbidden"));
  await assert.rejects(host().send(command, {}), refusal("forbidden"));
  assert.deepEqual(await rest(id), open, "none of them changed anything");
  const cancelled = await send("cancel", id);
  assert.deepEqual([cancelled.status, cancelled.waits], ["cancelled", undefined]);
  await assert.rejects(answer(id, { gate, text: "Yes" }), refusal("conflict"));
  assert.equal(calls.length, 1);
});

await test("an answer to a question is one under one key and a conflict under two", async (t) => {
  const { start, call, answer, rest } = await stage(t, PLAIN);
  const id = await start();
  (await call(0)).settle({ question: { question: "May I?" } });
  const gate = (await rest(id)).waits?.gate;
  const { seq } = await answer(id, { key: "k", gate, text: " In my\nown words " });
  const { input } = await call(1);
  assert.equal(/** @type {JsonObject[]} */ (input.asked)[0]?.text, " In my\nown words ");
  const after = (await rest(id)).seq;
  assert.ok(after >= seq);
  assert.equal((await answer(id, { key: "k", gate, text: " In my\nown words " })).seq, after);
  await assert.rejects(answer(id, { key: "l", gate, text: "No" }), refusal("conflict"));
  await assert.rejects(answer(id, { key: "k", gate, text: "No" }), refusal("conflict"));
});

await test("a question in the words of one before it, and one that has the name of a gate", async (t) => {
  const { start, call, calls, answer, rest } = await stage(t, FULL, { auto: beside });
  const id = await start();
  for (const [index, [question, text]] of [
    ["Again?", "a"],
    ["review", "b"],
    ["Again?", "c"],
  ].entries()) {
    (await call(index + 1)).settle({ question: { question } });
    await rest(id);
    await answer(id, { text });
  }
  const { input, settle } = await call(4);
  assert.deepEqual(input.asked, [
    { question: "Again?", text: "a", note: null },
    { question: "review", text: "b", note: null },
    { question: "Again?", text: "c", note: null },
  ]);
  settle({ text: "made" });
  assert.equal((await rest(id)).gate?.name, "review", "the gate opens all the same");
  await answer(id, { text: "go" });
  assert.equal((await rest(id)).status, "completed");
  // One name holds one answer, the latest: that of the gate.
  const answers = { "Again?": { text: "c", note: null }, review: { text: "go", note: null } };
  assert.deepEqual(calls.at(-1)?.input.answers, answers);
});

const WRONG = [
  null,
  "May I?",
  "",
  7,
  true,
  false,
  [],
  ["May I?"],
  {},
  { question: "" },
  { question: 7 },
  { question: null },
  { question: ["May I?"] },
  { choices: ["Yes"], comment: "No sentence." },
];
await test("a question without its sentence fails the task, whatever text stands beside it", async (t) => {
  const { start, call, calls, rest, story } = await stage(t, PLAIN);
  for (const [index, question] of WRONG.entries()) {
    const id = await start({ key: String(index) });
    (await call(calls.length)).settle({ text: "made", question });
    const { status, error, waits } = await rest(id);
    const at = JSON.stringify(question);
    assert.deepEqual([status, error?.code, waits], ["failed", "worker", undefined], at);
    assert.equal(
      (await story(id)).some(([type]) => type === "wait.began"),
      false,
      at,
    );
  }
});

await test("nothing but a turn that works can ask", async (t) => {
  for (const [index, kind] of ["notes", "work", "sound", "judge"].entries()) {
    const auto = (/** @type {TrustedInput & JsonObject} */ x, /** @type {string} */ name) => {
      const mine = (name === "turn" ? x.kind : name) === kind;
      if (mine) return { question: { question: "May I?" } };
      return beside(x, name) ?? { text: "made" };
    };
    const { start, rest, answer } = await stage(t, FULL, { auto });
    const id = await start();
    const now = await rest(id);
    if (kind === "judge") await answer(id, { text: "go" });
    const { status, error } = await rest(id);
    const expected = kind === "work" ? ["waiting", undefined] : ["failed", "worker"];
    assert.deepEqual([status, error?.code], expected, `${index} ${kind} ${now.status}`);
  }
});

/** @param {boolean | undefined} value */
const says = (value) => (value === undefined ? "" : `${EXTENSION}: {unattended: ${value}}, `);
/** @param {boolean | undefined} root @param {boolean | undefined} scope @param {boolean | undefined} leaf */
const nested = (root, scope, leaf) => `${HEAD}repositories: []
blueprint:
  ${says(root).replace(", ", "")}
  worker: lead
  start: {to: part}
  stages:
    part:
      ${says(scope).replace(", ", "")}
      worker: maker
      start: {to: [{stage: make, when: It is wanted.}]}
      stages:
        make: {worker: maker, prompt: Make it., ${says(leaf)}to: end}
      to: end
`;

/** @param {JsonObject} x */
const agreeing = (x) => (x.kind === "judge" ? { yes: true } : undefined);
const WORDS = [undefined, true, false];
await test("unattended is what the nearest place says, and the start stands above all of them", async (t) => {
  for (const root of WORDS) {
    for (const scope of WORDS) {
      for (const leaf of WORDS) {
        for (const given of [undefined, true]) {
          const at = JSON.stringify({ root, scope, leaf, given }) ?? "";
          const { start, call, calls, rest, story } = await stage(t, nested(root, scope, leaf), {
            auto: agreeing,
          });
          const id = await start(given ? { unattended: given } : {});
          const { input, settle } = await call(1);
          const alone = given ?? leaf ?? scope ?? root ?? false;
          assert.deepEqual(
            [input.unattended, "unattended" in input],
            [alone || undefined, alone],
            at,
          );
          assert.equal("unattended" in (calls[0]?.input ?? {}), false, "a judge is told nothing");
          settle({ question: { question: "May I?" } });
          const { status, error } = await rest(id);
          assert.deepEqual(
            [status, error?.code],
            alone ? ["failed", "worker"] : ["waiting", undefined],
            at,
          );
          const [started] = await story(id);
          assert.equal(started?.[1].unattended, given ?? null, at);
        }
      }
    }
  }
});

await test("a turn that is unattended counts by its text alone, whatever its question is", async (t) => {
  const { start, call, calls, rest, story } = await stage(t, PLAIN);
  for (const [index, question] of [{ question: "May I?" }, ...WRONG].entries()) {
    const id = await start({ key: String(index), unattended: true });
    (await call(calls.length)).settle({
      text: "I went on.",
      question,
      usage: { input: 1, output: 2 },
    });
    const { status, output } = await rest(id);
    assert.deepEqual([status, output], ["completed", "I went on."]);
    const { effect, ...returned } =
      (await story(id)).find(([type]) => type === "returned")?.[1] ?? {};
    const usage = { input: 1, output: 2 };
    assert.ok(effect);
    assert.deepEqual(returned, {
      kind: "work",
      stage: "make",
      visit: 1,
      text: "I went on.",
      usage,
    });
  }
});

await test("the gates and the waits of an unattended task open, and only its work is told", async (t) => {
  const yaml = `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: merge}
  stages:
    merge: {worker: lead, prompt: Wait for it., ${EXTENSION}: {wait: merged}, to: make}
    make: {worker: maker, prompt: Make it., ${EXTENSION}: {before: notes, after: sound}, gates: {review: {prompt: Good?, outputs: go | redo}}, to: [{stage: make, when: The reviewer answered redo.}, {stage: end, when: The reviewer answered go.}]}
`;
  const auto = (/** @type {TrustedInput & JsonObject} */ x, /** @type {string} */ name) =>
    name === "merged" ? undefined : (beside(x, name) ?? { text: "made" });
  const { start, call, calls, answer, rest } = await stage(t, yaml, { auto });
  const id = await start({ unattended: true });
  const { report, settle } = await call(0);
  report({ waiting: { for: "checks" } });
  await answer(id, { text: "make" });
  settle({ text: "late" });
  assert.equal((await rest(id)).gate?.name, "review");
  await answer(id, { text: "go" });
  assert.equal((await rest(id)).status, "completed");
  const told = calls.map(({ name, input }) => [
    name === "turn" ? input.kind : name,
    input.unattended,
  ]);
  const expected = [["merged"], ["notes"], ["work", true], ["sound"], ["judge"], ["judge"]];
  assert.deepEqual(
    told,
    expected.map(([name, word]) => [name, word]),
  );
});

await test("a task that continues an unattended one has what its own start says", async (t) => {
  const { start, call, rest } = await stage(t, PLAIN);
  const first = await start({ key: "a", unattended: true });
  (await call(0)).settle({ text: "made" });
  assert.equal((await rest(first)).status, "completed");
  await start({ key: "b", from: first });
  assert.equal("unattended" in (await call(1)).input, false);
  await start({ key: "c", from: first, unattended: true });
  assert.equal((await call(2)).input.unattended, true);
});

await test("unattended is content of a start, and its one value is true", async (t) => {
  const { start, calls, rest, reopen } = await stage(t, PLAIN);
  const alone = await start({ key: "a", unattended: true });
  const attended = await start({ key: "b" });
  await rest(alone);
  await reopen();
  assert.equal(await start({ key: "a", unattended: true }), alone);
  assert.equal(await start({ key: "b" }), attended);
  assert.equal(await start({ key: "b", unattended: undefined }), attended);
  await assert.rejects(start({ key: "a" }), refusal("conflict"));
  await assert.rejects(start({ key: "b", unattended: true }), refusal("conflict"));
  await rest(alone);
  const made = calls.length;
  for (const unattended of [false, null, "true", 1, {}, []]) {
    await assert.rejects(
      start({ key: "c", unattended }),
      refusal("invalid"),
      JSON.stringify(unattended),
    );
  }
  await rest(alone);
  assert.equal(calls.length, made);
});
