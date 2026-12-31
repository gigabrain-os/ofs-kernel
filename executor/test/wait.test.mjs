// Waiting (API.md, DECISIONS.md 27): any call can say that it waits, a stage can do nothing else,
// and a person can say one of its ways in its place.
// Waits under a crash: crash.test.mjs. In generated plans: engine, ofs and scopes.property.test.mjs.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { EXTENSION, refusal, turns } from "./support.mjs";
import { HEAD, recorded, stage } from "./waiting.mjs";

// One call of each kind, in the order they are made.
const WHOLE = `${HEAD}repositories: [{owner: acme, name: tools}]
blueprint:
  worker: lead
  start: {to: merge}
  stages:
    merge: {worker: lead, prompt: Wait for it., ${EXTENSION}: {wait: merged, who: reviewer}, to: make}
    make: {worker: maker, prompt: Make it., ${EXTENSION}: {before: notes, after: sound}, to: [{stage: end, when: It is done.}]}
`;
const KINDS = ["workspace", "wait", "before", "work", "after", "judge"];

/** @param {TrustedInput & JsonObject} x @param {string} name @returns {unknown} */
function answering(x, name) {
  if (name === "workspace") return { dir: "/space" };
  return x.kind === "judge" ? { yes: true } : { text: `${name} ${x.visit}` };
}

const round = () => ({ text: "again" });
/** @param {JsonObject} x */
const agreeing = (x) => (x.kind === "judge" ? { yes: true } : undefined);

/** @param {string} to @param {{ gates?: string, who?: string }} [more] */
const waitingFor = (to, { gates = "", who = "" } = {}) => `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: merge}
  stages:
    merge: {worker: lead, prompt: Wait for it., ${EXTENSION}: {wait: merged${who}}, ${gates}to: ${to}}
    next: {worker: maker, prompt: Go on., to: end}
    other: {worker: maker, prompt: Go back., to: end}
`;
/** @param {string} to @param {string} [says] */
const way = (to, says) =>
  `{stage: ${to}, when: It is ${to}.${says === undefined ? "" : `, ${EXTENSION}: {says: "${says}"}`}}`;
const ONE = waitingFor("next");
const LINES = waitingFor(`[${way("next", "merged")}, ${way("other", "closed")}]`);

for (const [index, kind] of KINDS.entries()) {
  for (const clock of /** @type {const} */ (["stall", "wall"])) {
    await test(`a ${kind} call says that it waits: its ${clock} clock rests and then begins anew`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const limits = clock === "stall" ? { stall: 40 } : { stall: 100_000, wall: 40 };
      let made = 0;
      const auto = (/** @type {TrustedInput & JsonObject} */ x, /** @type {string} */ name) =>
        made++ === index ? undefined : answering(x, name);
      const { start, call, rest, story, host } = await stage(t, WHOLE, { auto, limits });
      const id = await start();
      const { input, report } = await call(index);
      const { seq } = await host().read(id);
      t.mock.timers.tick(39);
      report({ waiting: { for: "a place", who: "ops", says: "Third in line." }, load: 7 });
      const now = await host().read(id);
      const [began] = await recorded(host(), id, seq);
      const { effect, stage: at = "start", visit = 0 } = input;
      const place = { effect, kind, stage: at, visit };
      const said = { for: "a place", who: "ops", says: "Third in line." };
      const gate = kind === "wait" ? { gate: effect } : {};
      const ways = kind === "wait" ? { ways: [{ answer: "make", to: "make", when: null }] } : {};
      assert.deepEqual(await story(id, seq), [["wait.began", { ...place, ...said, ...gate }]]);
      assert.equal(now.status, "waiting");
      assert.deepEqual(now.waits, { ...said, since: began?.data.at, ...gate, ...ways });
      if (kind !== "wait") {
        const wrong = { kind: "answer", id, key: "no", gate: effect, text: "make" };
        await assert.rejects(host().send(wrong), refusal("forbidden"));
      }

      t.mock.timers.tick(1_000_000);
      report({ seen: "progress starts no clock while it waits" });
      report({ waiting: said });
      t.mock.timers.tick(1_000_000);
      assert.deepEqual(await rest(id), now, "both clocks rest");
      report({ waiting: null, by: "user:ana" });
      const { waits: _waits, ...going } = now;
      assert.deepEqual(await rest(id), { ...going, status: "running", seq: now.seq + 1 });
      assert.deepEqual(await story(id, now.seq), [["wait.ended", { ...place, by: "user:ana" }]]);
      t.mock.timers.tick(39);
      assert.equal((await rest(id)).status, "running", "the clock began anew");
      t.mock.timers.tick(1);
      const { status, error } = await rest(id);
      assert.deepEqual([status, error?.code], ["failed", "timeout"]);
      assert.match(error?.message ?? "", new RegExp(`${clock} limit of 40 ms`));
    });
  }
}

await test("progress moves the wall clock no further, and an end nobody began does not either", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { start, call, rest } = await stage(t, ONE, { limits: { stall: 40, wall: 100 } });
  const id = await start();
  const { report } = await call(0);
  for (const data of [{ note: "a" }, { waiting: null }, { note: "b" }]) {
    t.mock.timers.tick(30);
    report(data);
  }
  assert.equal((await rest(id)).status, "running");
  t.mock.timers.tick(10);
  assert.match((await rest(id)).error?.message ?? "", /wall limit of 100 ms/);
});

await test("a wait is recorded when it begins, when it is another and when it ends, and never when it is the same", async (t) => {
  const { start, call, host, story } = await stage(t, waitingFor("next", { who: ", who: queue" }));
  const id = await start();
  const { input, report } = await call(0);
  const { seq } = await host().read(id);
  const place = { effect: input.effect, kind: "wait", stage: "merge", visit: 1 };
  const live = host().watch(id, seq);
  const first = live.next();
  await turns();
  const gate = { gate: input.effect };
  /** @type {[JsonObject, JsonObject | null, [string, string | null, string] | null][]} */
  const reports = [
    [{ waiting: null, by: "user:ana" }, null, null],
    [
      { waiting: { for: "checks" } },
      { for: "checks", who: "queue", says: "", ...gate },
      ["checks", "queue", ""],
    ],
    [
      { waiting: { for: "checks", who: null, says: "Two run." } },
      null,
      ["checks", "queue", "Two run."],
    ],
    [{ waiting: { for: "checks", who: "queue" }, by: "user:ana" }, null, ["checks", "queue", ""]],
    [{ note: "still" }, null, ["checks", "queue", ""]],
    [
      { waiting: { for: "checks", who: "ana", says: "x", z: 1 } },
      { for: "checks", who: "ana", says: "x", ...gate },
      ["checks", "ana", "x"],
    ],
    [
      { waiting: { for: "a date", who: "ana" } },
      { for: "a date", who: "ana", says: "", ...gate },
      ["a date", "ana", ""],
    ],
    [{ waiting: null, by: 7 }, { by: null }, null],
    [{ waiting: null, by: "user:ana" }, null, null],
    [
      { waiting: { for: "checks" } },
      { for: "checks", who: "queue", says: "", ...gate },
      ["checks", "queue", ""],
    ],
    [{ waiting: null, by: "" }, { by: null }, null],
    [
      { waiting: { for: "checks" } },
      { for: "checks", who: "queue", says: "", ...gate },
      ["checks", "queue", ""],
    ],
    [{ waiting: null }, { by: null }, null],
    [
      { waiting: { for: "checks" } },
      { for: "checks", who: "queue", says: "", ...gate },
      ["checks", "queue", ""],
    ],
    [{ waiting: null, by: "user:ana" }, { by: "user:ana" }, null],
  ];
  const expected = [];
  for (const [data, record, shown] of reports) {
    report(data);
    if (record !== null) {
      expected.push(["for" in record ? "wait.began" : "wait.ended", { ...place, ...record }]);
    }
    const { status, waits, seq: now } = await host().read(id);
    assert.equal(now, seq + expected.length, JSON.stringify(data));
    assert.equal(status, shown === null ? "running" : "waiting");
    assert.deepEqual(waits && [waits.for, waits.who, waits.says], shown ?? undefined);
  }
  assert.deepEqual(await story(id, seq), expected);
  const progress = [];
  for (let item = await first; !item.done; item = await live.next()) {
    if (item.value.type === "progress") progress.push(item.value.data);
    if (progress.length === reports.length) break;
  }
  const here = { effect: input.effect, stage: "merge", visit: 1 };
  assert.deepEqual(
    progress,
    reports.map(([data]) => ({ ...data, ...here })),
  );
});

await test("a wrong report throws, is told to nobody and restarts no clock", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { start, call, host, rest } = await stage(t, ONE, { limits: { stall: 40 } });
  const id = await start();
  const { report } = await call(0);
  const before = await host().read(id);
  const live = host().watch(id, before.seq);
  const first = live.next();
  t.mock.timers.tick(39);
  const wrong = [
    "a place",
    "",
    true,
    false,
    0,
    7,
    [],
    ["a"],
    {},
    { for: "" },
    { for: 7 },
    { for: null },
    { for: ["a"] },
    { who: "ana" },
    { for: "a", who: "" },
    { for: "a", who: 7 },
    { for: "a", who: {} },
    { for: "a", says: null },
    { for: "a", says: 7 },
    { for: "a", says: ["b"] },
  ];
  for (const waiting of wrong) {
    assert.throws(() => report({ waiting }), refusal("invalid"), JSON.stringify(waiting));
  }
  assert.deepEqual(await host().read(id), before);
  t.mock.timers.tick(1);
  assert.equal((await rest(id)).error?.code, "timeout");
  assert.equal((await first).value?.type, "failed", "no watcher heard of any");
});

await test("what a call reports after an answer, a cancel or its own end is dropped", async (t) => {
  const { start, call, calls, host, rest, answer, send } = await stage(t, ONE);
  const late = { waiting: { for: "late" } };
  for (const how of ["answered", "cancelled", "returned"]) {
    const id = await start({ key: how });
    const { report, signal, settle } = await call(calls.length);
    report({ waiting: { for: "checks" } });
    if (how === "answered") await answer(id, { text: "next" });
    else if (how === "cancelled") await send("cancel", id);
    else settle({ text: "merged" });
    if (how !== "returned") assert.equal(signal.aborted, true, "aborted with the commit");
    const { seq } = await rest(id);
    const live = host().watch(id, seq).next();
    await turns(2);
    report(late);
    report({ waiting: 7 });
    settle({ text: "late" });
    const now = await rest(id);
    // The turn that follows an answer is asked for once the aborted call has settled.
    assert.deepEqual([now.seq, now.waits], [seq, undefined], how);
    if (how === "answered") assert.equal(calls.at(-1)?.input.stage, "next");
    if (how !== "cancelled") await send("cancel", id);
    assert.notEqual((await live).value?.type, "progress");
  }
});

await test("a call says no more from the moment it has settled", async (t) => {
  const { start, call, rest, story } = await stage(t, ONE);
  const id = await start();
  const { report, settle } = await call(0);
  settle({ text: "next" });
  await Promise.resolve();
  report({ waiting: { for: "late" } });
  await rest(id);
  assert.ok(!(await story(id)).some(([type]) => type === "wait.began"));
});

await test("a call that is out of time has failed before its signal tells it, so no answer comes in between", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { start, call, calls, rest, send, reopen } = await stage(t, ONE, {
    limits: { stall: 40 },
  });
  const id = await start();
  (await call(0)).report({ waiting: { for: "checks" } });
  await reopen();
  // Called again it has said nothing yet, and can be answered since it waited before.
  const { signal, input } = await call(1);
  /** @type {Promise<unknown> | undefined} */
  let answered;
  signal.addEventListener("abort", () => {
    answered = send("answer", id, { gate: input.effect, text: "next" }).catch(({ code }) => code);
  });
  t.mock.timers.tick(40);
  const { status, error } = await rest(id);
  assert.deepEqual([status, error?.code, await answered], ["failed", "timeout", "conflict"]);
  assert.equal(calls.length, 2);
});

await test("no call but a stage that waits can be answered while it waits", async (t) => {
  for (const [index, kind] of KINDS.entries()) {
    if (kind === "wait") continue;
    let made = 0;
    const auto = (/** @type {TrustedInput & JsonObject} */ x, /** @type {string} */ name) =>
      made++ === index ? undefined : answering(x, name);
    const { start, call, answer, host } = await stage(t, WHOLE, { auto });
    const id = await start();
    const { input, report } = await call(index);
    for (const waits of [false, true]) {
      if (waits) report({ waiting: { for: "a place" } });
      const before = await host().read(id);
      assert.deepEqual([before.waits?.gate, before.waits?.ways], [undefined, undefined]);
      for (const gate of [input.effect, "undefined"]) {
        await assert.rejects(answer(id, { gate, text: "make" }), refusal("conflict"), kind);
      }
      assert.deepEqual(await host().read(id), before);
    }
  }
});

/** @type {[string, JsonObject | null, (string | null)[] | null, unknown[]][]} */
const FIRST = [
  ["the same wait", { waiting: { for: "checks", who: "ops" } }, ["checks", "ops", ""], []],
  [
    "the same with other words",
    { waiting: { for: "checks", who: "ops", says: "One." } },
    ["checks", "ops", "One."],
    [],
  ],
  ["another wait", { waiting: { for: "a date" } }, ["a date", null, ""], ["wait.began"]],
  ["an end", { waiting: null, by: "user:ana" }, null, ["wait.ended", "user:ana"]],
  ["progress without the field", { note: "on", by: "user:ana" }, null, ["wait.ended", null]],
  ["nothing before it returns", null, null, []],
];
for (const how of ["restart", "pause"]) {
  for (const [name, report, shown, leaves] of FIRST) {
    await test(`a call that waited is made again after a ${how}, and its first report is ${name}`, async (t) => {
      const { start, call, calls, host, story, rest, reopen, send } = await stage(t, ONE);
      const id = await start();
      const first = await call(0);
      first.report({ waiting: { for: "checks", who: "ops", says: "Two run." } });
      const before = await host().read(id);
      if (how === "restart") await reopen();
      else {
        const paused = await send("pause", id);
        assert.deepEqual(paused, { ...before, seq: before.seq + 1, paused: true });
        assert.equal(first.signal.aborted, true);
        first.report({ waiting: null });
        first.settle({ text: "late" });
        assert.deepEqual(await rest(id), paused);
        await send("resume", id);
      }
      const again = await call(1);
      assert.deepEqual(again.input, first.input, "the same effect, input and since");
      const now = await rest(id);
      assert.deepEqual({ ...now, seq: 0 }, { ...before, seq: 0 }, "its wait goes on meanwhile");
      if (report !== null) again.report(report);
      const { waits, seq } = await host().read(id);
      const kept = (await story(id, now.seq)).map(([type, { by }]) =>
        by === undefined ? [type] : [type, by],
      );
      assert.deepEqual(kept.flat(), leaves);
      assert.equal(seq, now.seq + (leaves.length > 0 ? 1 : 0));
      if (report !== null) {
        assert.deepEqual(waits ? [waits.for, waits.who, waits.says] : null, shown);
        if (leaves.length === 0) assert.equal(waits?.since, before.waits?.since);
        // Only the first report ends a wait by saying nothing of it.
        again.report({ note: "more" });
        assert.equal((await host().read(id)).seq, seq);
      }
      again.settle({ text: "merged" });
      await call(2);
      assert.deepEqual([calls[2]?.input.previous, calls.length], ["merged", 3]);
    });
  }
}

for (const how of ["restart", "pause"]) {
  await test(`a call that says nothing after a ${how} stalls, whatever its snapshot shows`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { start, call, host, rest, reopen, send } = await stage(t, ONE, {
      limits: { stall: 40 },
    });
    const id = await start();
    const first = await call(0);
    first.report({ waiting: { for: "checks" } });
    if (how === "restart") await reopen();
    else {
      await send("pause", id);
      first.settle({ text: "late" });
      await send("resume", id);
    }
    await call(1);
    t.mock.timers.tick(39);
    assert.equal((await host().read(id)).status, "waiting");
    t.mock.timers.tick(1);
    const { status, error, waits } = await rest(id);
    assert.deepEqual([status, error?.code, waits], ["failed", "timeout", undefined]);
  });
}

await test("what was said last is shown over a pause, and what was recorded after a restart", async (t) => {
  const { start, call, host, reopen, send } = await stage(t, ONE);
  const id = await start();
  const { report } = await call(0);
  report({ waiting: { for: "checks", says: "Three run." } });
  report({ waiting: { for: "checks", says: "One runs." } });
  const { waits } = await host().read(id);
  assert.equal(waits?.says, "One runs.");
  assert.deepEqual((await send("pause", id)).waits, waits);
  await reopen();
  assert.deepEqual((await host().read(id)).waits, { ...waits, says: "Three run." });
});

await test("the last word of an earlier wait never shows at a later one, a question and a gate included", async (t) => {
  const gates = "gates: {review: {prompt: Good?, outputs: go}}, ";
  const { start, call, host, rest, answer } = await stage(t, waitingFor("next", { gates }));
  const id = await start();
  const wait = await call(0);
  const say = async () => (await host().read(id)).waits?.says;
  wait.report({ waiting: { for: "checks", says: "a" } });
  wait.report({ waiting: { for: "checks", says: "b" } });
  wait.report({ waiting: { for: "a date" } });
  assert.equal(await say(), "");
  wait.report({ waiting: { for: "a date", says: "c" } });
  wait.report({ waiting: null });
  wait.report({ waiting: { for: "a date" } });
  assert.equal(await say(), "");
  wait.report({ waiting: { for: "a date", says: "d" } });
  wait.settle({ text: "" });
  assert.equal((await rest(id)).waits?.says, "Good?");
  await answer(id, { text: "go" });
  const turn = await call(1);
  turn.report({ waiting: { for: "a place", says: "e" } });
  turn.report({ waiting: { for: "a place", says: "f" } });
  turn.settle({ question: { question: "May I?" } });
  assert.equal((await rest(id)).waits?.says, "May I?");
  await answer(id, { text: "Yes" });
  (await call(2)).report({ waiting: { for: "a place" } });
  assert.equal(await say(), "");
});

/** @type {[string, string, string, string | undefined, string, number][]} */
const SAID = [
  ["a line", way("next", "merged"), "merged", undefined, "merged", 0],
  [
    "a line, with a note",
    way("next", "merged"),
    "merged",
    "at 7\nby hand",
    "merged\nat 7\nby hand",
    0,
  ],
  ["a line, with a blank note", way("next", "merged"), "merged", " \n", "merged", 0],
  ["a condition", way("next"), "next", undefined, "", 0],
  ["a condition, with a note", way("next"), "next", "at 7", "at 7", 0],
  ["a condition, with a blank note", way("next"), "next", " ", "", 0],
  ["the end", way("end"), "end", "at 7", "at 7", 0],
  ["the end by a line", way("end", "over"), "over", undefined, "over", 0],
  ["the second of two", `${way("other", "closed")}, ${way("next")}`, "next", undefined, "", 1],
  // Of two with one word the first is taken, with its target and its line.
  [
    "a word twice, the line first",
    `${way("other", "next")}, ${way("next")}`,
    "next",
    undefined,
    "next",
    0,
  ],
  [
    "a word twice, the stage first",
    `${way("next")}, ${way("other", "next")}`,
    "next",
    undefined,
    "",
    0,
  ],
];
for (const [name, to, word, note, text, edge] of SAID) {
  await test(`a person says a way of a stage that waits: ${name}`, async (t) => {
    const { start, call, calls, host, answer, story, rest } = await stage(t, waitingFor(`[${to}]`));
    const id = await start();
    const { report, input, settle } = await call(0);
    report({ waiting: { for: "checks" } });
    const { waits, seq } = await host().read(id);
    const words = waits?.ways?.map((one) => one.answer) ?? [];
    assert.deepEqual([new Set(words).size, words.includes(word)], [words.length, true]);
    await answer(id, { text: word, ...(note !== undefined && { note }), by: "user:ana" });
    const said = { text: word, note: note ?? null };
    settle({ text: "late" });
    const now = await rest(id);
    const [answered, routed, ...rested] = await story(id, seq);
    const place = { stage: "merge", visit: 1 };
    assert.deepEqual(answered, [
      "wait.answered",
      { gate: input.effect, ...said, by: "user:ana", ...place },
    ]);
    const target = /** @type {string} */ (/stage: (\w+)/.exec(to.split("}, {")[edge] ?? "")?.[1]);
    const line = text.startsWith(word) && text !== "" ? { says: word } : {};
    assert.deepEqual(routed, ["routed", { from: "merge", to: target, edge, visit: 1, ...line }]);
    assert.equal(
      calls.filter(({ input: { kind } }) => kind === "judge").length,
      0,
      "nobody judges it",
    );
    const answers = { "Wait for it.": said };
    if (target === "end") {
      assert.deepEqual(
        [now.status, now.output, rested],
        ["completed", text, [["completed", { output: text }]]],
      );
      return;
    }
    const next = calls[1]?.input;
    assert.deepEqual([next?.stage, next?.previous, next?.answers], [target, text, answers]);
    assert.deepEqual(next?.results, { merge: { visit: 1, text, answers } });
  });
}

await test("a stage without a list has the one way of its target, and only the words of its ways are taken", async (t) => {
  const { start, call, host, answer } = await stage(t, LINES);
  const id = await start();
  const { report, input } = await call(0);
  await assert.rejects(
    answer(id, { gate: input.effect, text: "merged" }),
    refusal("conflict"),
    "it has not said that it waits",
  );
  report({ waiting: { for: "checks" } });
  const before = await host().read(id);
  for (const text of ["next", "Merged", "merged ", "", undefined, 7, null, ["merged"]]) {
    await assert.rejects(answer(id, { text }), refusal("answer"), JSON.stringify(text));
  }
  await assert.rejects(answer(id, { text: "merged", gate: `${id}.9` }), refusal("conflict"));
  assert.deepEqual(await host().read(id), before);
  report({ waiting: null });
  await assert.rejects(
    answer(id, { gate: input.effect, text: "merged" }),
    refusal("conflict"),
    "it goes on",
  );
});

for (const paused of [false, true]) {
  await test(`gates follow an answer in place of a wait, then its way, unjudged${paused ? ", with a pause around it" : ""}`, async (t) => {
    const gates =
      "gates: {first: {prompt: Good?, outputs: go}, second: {prompt: Sure?, when: It is big., outputs: yes | no}}, ";
    const to = `[${way("other", "closed")}, ${way("next")}]`;
    const { start, call, calls, host, answer, story, rest, reopen, send } = await stage(
      t,
      waitingFor(to, { gates }),
      { auto: agreeing },
    );
    const id = await start();
    const { report, settle } = await call(0);
    report({ waiting: { for: "checks" } });
    const { seq } = await host().read(id);
    if (paused) await send("pause", id);
    const answered = await answer(id, { text: "next", note: "N" });
    settle({ text: "late" });
    if (paused) {
      assert.deepEqual(
        [answered.status, answered.paused, answered.waits],
        ["running", true, undefined],
      );
      assert.deepEqual({ ...(await rest(id)) }, answered);
      await reopen();
      assert.deepEqual(await rest(id), answered, "the answer stands, also over a restart");
      assert.equal(calls.length, 1);
      await send("resume", id);
    }
    const open = await host().read(id);
    assert.deepEqual(
      [open.gate?.name, open.waits?.for, open.waits?.gate],
      ["first", "first", undefined],
    );
    await answer(id, { text: "go" });
    await rest(id);
    await answer(id, { text: "no" });
    const turn = await call(2);
    const said = {
      "Wait for it.": { text: "next", note: "N" },
      first: { text: "go", note: null },
      second: { text: "no", note: null },
    };
    assert.deepEqual(
      [turn.input.stage, turn.input.previous, turn.input.answers],
      ["next", "N", said],
    );
    assert.deepEqual(
      Object.keys(turn.input.answers),
      Object.keys(said),
      "before those of the gates",
    );
    const types = (await story(id, seq)).map(([type, { kind }]) =>
      kind ? `${type} ${kind}` : type,
    );
    const kept = types.filter((type) => !["paused", "resumed"].includes(type));
    assert.deepEqual(kept, [
      "wait.answered",
      "gate.opened",
      "gate.answered",
      "requested judge",
      "returned judge",
      "gate.opened",
      "gate.answered",
      "routed",
      "entered",
      "requested work",
    ]);
  });
}

await test("an answer in place of a wait counts for until, also when it is given while the task is paused", async (t) => {
  for (const paused of [false, true]) {
    const { start, call, host, answer, story, send, rest } = await stage(t, LINES);
    const id = await start({ until: "merge" });
    const { report, settle } = await call(0);
    report({ waiting: { for: "checks" } });
    const { seq } = await host().read(id);
    if (paused) await send("pause", id);
    await answer(id, { text: "closed", note: "N" });
    settle({ text: "late" });
    if (paused) await send("resume", id);
    const { status, output } = await rest(id);
    assert.deepEqual([status, output], ["completed", "closed\nN"]);
    const types = (await story(id, seq)).map(([type]) => type);
    assert.deepEqual(
      types,
      paused ? ["paused", "wait.answered", "resumed", "completed"] : ["wait.answered", "completed"],
    );
  }
});

await test("a stage that waits in a scope is answered there, and its way to end leaves the scope", async (t) => {
  const planner = "Wait inside.";
  const yaml = `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: part}
  stages:
    part:
      worker: maker
      start: {to: merge}
      stages:
        merge: {worker: maker, prompt: ${planner}, ${EXTENSION}: {wait: merged}, to: [${way("end", "merged")}]}
      to: end
`;
  const { start, call, host, answer, story, rest } = await stage(t, yaml);
  const id = await start();
  const { report, input } = await call(0);
  report({ waiting: { for: "checks" } });
  report({ waiting: null });
  report({ waiting: { for: "checks" } });
  const { seq } = await host().read(id);
  await answer(id, { text: "merged" });
  assert.deepEqual([(await rest(id)).status, (await rest(id)).output], ["completed", "merged"]);
  const events = await story(id);
  const waits = events.filter(([type]) => type.startsWith("wait."));
  assert.deepEqual(
    waits.map(([type, { scope }]) => [type, scope]),
    [
      ["wait.began", "part"],
      ["wait.ended", "part"],
      ["wait.began", "part"],
      ["wait.answered", "part"],
    ],
  );
  const place = { stage: "merge", visit: 1, scope: "part" };
  assert.deepEqual(
    events.slice(seq - 1).map(([type]) => type),
    ["wait.began", "wait.answered", "routed", "exited", "routed", "completed"],
  );
  assert.deepEqual(
    events.filter(([type]) => type === "entered"),
    [["entered", { ...place, wait: "merged" }]],
  );
  const asked = events.filter(([type]) => type === "requested");
  assert.deepEqual(asked, [
    ["requested", { effect: input.effect, kind: "wait", ...place, wait: "merged" }],
  ]);
});

await test("the same answer twice is one under one key and a conflict under two", async (t) => {
  const { start, call, calls, host, answer, rest, reopen } = await stage(t, LINES);
  const id = await start();
  const { report, settle, input } = await call(0);
  report({ waiting: { for: "checks" } });
  const given = { key: "k", gate: input.effect, text: "merged" };
  await answer(id, given);
  const { seq } = await host().read(id);
  assert.equal((await answer(id, given)).seq, seq);
  await assert.rejects(answer(id, { ...given, key: "other" }), refusal("conflict"));
  await assert.rejects(answer(id, { ...given, note: "N" }), refusal("conflict"), "other content");
  settle({ text: "late" });
  await rest(id);
  await reopen();
  assert.equal((await answer(id, given)).seq, seq);
  await rest(id);
  assert.deepEqual(
    calls.map((made) => made.input.stage),
    ["merge", "next", "next"],
  );
});

await test("of an answer and the text of the call the one committed first counts", async (t) => {
  const { start, call, calls, host, answer, rest } = await stage(t, LINES);
  const first = await start({ key: "a" });
  const one = await call(0);
  one.report({ waiting: { for: "checks" } });
  // The call has returned and its text is not recorded yet.
  one.settle({ text: "merged\nby the script" });
  await answer(first, { text: "closed" });
  await rest(first);
  assert.deepEqual([calls[1]?.input.stage, calls[1]?.input.previous], ["other", "closed"]);

  const second = await start({ key: "b" });
  const two = await call(2);
  two.report({ waiting: { for: "checks" } });
  two.settle({ text: "merged\nby the script" });
  await rest(second);
  const { seq } = await host().read(second);
  await assert.rejects(
    answer(second, { gate: two.input.effect, text: "closed" }),
    refusal("conflict"),
  );
  assert.equal((await host().read(second)).seq, seq);
  assert.deepEqual(
    [calls[3]?.input.stage, calls[3]?.input.previous, calls[3]?.input.answers],
    ["next", "merged\nby the script", {}],
  );
});

await test("who watches sees an answer before what is sent as its call is aborted", async (t) => {
  const { start, call, host, answer, send, story } = await stage(t, waitingFor("next"));
  const id = await start();
  const { report, signal } = await call(0);
  report({ waiting: { for: "merge" } });
  const { seq } = await host().read(id);
  const live = host().watch(null, seq)[Symbol.asyncIterator]();
  const first = live.next();
  /** @type {Promise<unknown> | undefined} */
  let paused;
  signal.addEventListener("abort", () => {
    paused = send("pause", id);
  });
  await answer(id, { text: "next" });
  await paused;
  const seen = [(await first).value?.type];
  const types = (await story(id, seq)).map(([type]) => type);
  while (seen.length < types.length) seen.push((await live.next()).value?.type);
  assert.deepEqual(seen, types);
  assert.equal(types.at(-1), "paused");
});

await test("until the aborted call has settled no other is made for the task", async (t) => {
  const { start, call, calls, answer, rest } = await stage(t, LINES);
  const id = await start();
  const { report, reject } = await call(0);
  report({ waiting: { for: "checks" } });
  await answer(id, { text: "merged" });
  await rest(id);
  assert.equal(calls.length, 1, "the function still works");
  reject(new Error("stopped"));
  assert.equal((await rest(id)).status, "running");
  assert.equal(calls[1]?.input.stage, "next");
});

await test("another version of the wait holds the task, and an answer given meanwhile stands", async (t) => {
  const { start, call, calls, host, answer, rest, reopen, wired } = await stage(t, LINES);
  const id = await start();
  const { report } = await call(0);
  report({ waiting: { for: "checks" } });
  const { waits } = await host().read(id);
  const other = Object.assign(async () => ({ text: "" }), { version: "2" });
  for (const wait of /** @type {Record<string, TrustedFunction>[]} */ ([{}, { merged: other }])) {
    await reopen({ wait });
    const held = await rest(id);
    assert.deepEqual([held.status, held.error?.code, held.waits], ["waiting", "unbound", waits]);
    assert.match(held.error?.message ?? "", /^wait merged is pinned at version 1/);
  }
  await answer(id, { text: "closed" });
  const held = await rest(id);
  assert.deepEqual([held.status, held.error?.code, calls.length], ["running", "unbound", 1]);
  await reopen(wired);
  assert.equal((await call(1)).input.stage, "other");
});

await test("a wait that breaks or returns no text fails the task", async (t) => {
  const { start, call, calls, rest } = await stage(t, LINES);
  /** @type {[string, (made: OpenCall) => void, RegExp][]} */
  const ends = [
    ["worker", ({ reject }) => reject(new Error("no forge")), /^no forge$/],
    [
      "uncertain",
      ({ reject }) => reject(Object.assign(new Error("lost"), { code: "uncertain" })),
      /^lost$/,
    ],
    ["worker", ({ settle }) => settle({ yes: true }), /^the wait call returns \{text\}$/],
    [
      "worker",
      ({ settle }) => settle({ question: { question: "May I?" } }),
      /^the wait call returns \{text\}$/,
    ],
    [
      "worker",
      ({ settle }) => settle({ text: "neither line" }),
      /no condition of merge held.*"neither line"$/,
    ],
  ];
  for (const [index, [code, end, message]] of ends.entries()) {
    const id = await start({ key: String(index) });
    const made = await call(calls.length);
    made.report({ waiting: { for: "checks" } });
    end(made);
    const { status, error, waits } = await rest(id);
    assert.deepEqual([status, error?.code, waits], ["failed", code, undefined]);
    assert.match(error?.message ?? "", message);
  }
});

await test("a stage that waits counts a visit: it is not entered after the 32nd", async (t) => {
  const to = `[${way("merge", "again")}, ${way("end", "merged")}]`;
  const { start, calls, host } = await stage(t, waitingFor(to), { auto: round });
  const id = await start();
  for await (const { type } of host().watch(id)) if (type === "failed") break;
  const { error, waits } = await host().read(id);
  assert.deepEqual([error?.code, waits, calls.length], ["limit", undefined, 32]);
});

await test("a task that continues another finds what a person said in place of the wait", async (t) => {
  const { start, call, answer, rest } = await stage(t, LINES);
  const first = await start({ key: "a", until: "merge" });
  const { report, settle } = await call(0);
  report({ waiting: { for: "checks" } });
  await answer(first, { text: "closed", note: "N" });
  settle({ text: "late" });
  assert.equal((await rest(first)).status, "completed");
  await start({ key: "b", from: first, stage: "merge" });
  const { input } = await call(1);
  const answers = { "Wait for it.": { text: "closed", note: "N" } };
  assert.deepEqual([input.previous, input.answers], ["closed\nN", answers]);
  assert.deepEqual(input.results, { merge: { visit: 0, text: "closed\nN", answers } });
});
