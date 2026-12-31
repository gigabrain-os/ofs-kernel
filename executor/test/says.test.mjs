// An edge that names a line (API.md, DECISIONS.md 25): it is taken when the first line of what
// the stage left is that line, and nobody is asked. The engine alone decides, so most of this
// runs without a host.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { reduce } from "../src/engine/reduce.mjs";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import { EXTENSION, factory, refusal, scratch, start, until, wiring } from "./support.mjs";

/** @param {Partial<Stage>} fields @returns {Stage} */
const leaf = (fields) => ({
  worker: "lead",
  prompt: "Work.",
  inputs: null,
  outputs: null,
  gates: [],
  to: [{ stage: "end", when: null }],
  ...fields,
});

/** @param {Record<string, Stage>} stages @returns {Plan} */
const planOf = (stages) => ({
  worker: "lead",
  workspace: false,
  start: [{ stage: "make", when: null }],
  stages,
});

/** @param {string} stage @param {string} [says] @param {string} [when] @returns {Edge} */
const edge = (stage, says, when = "It is so.") => ({
  stage,
  when,
  ...(says !== undefined && { says }),
});

// Run a plan to its end: what each kind of call returns, and the word every gate is answered with.
/** @param {Plan} plan @param {{ text?: string, added?: string, yes?: boolean, word?: string }} given */
function play(plan, { text = "done", added = "", yes = true, word = "go" }) {
  const data = { factory: "/f", request: "r", by: null };
  let step = reduce(plan, null, { type: "started", id: "t", data });
  const records = [...step.records];
  /** @type {WorkRequest[]} */
  const calls = [];
  while (step.request !== null || step.state.gate !== null) {
    const { request, state } = step;
    /** @type {EngineInput} */
    let input = {
      type: "gate.answered",
      data: { gate: state.gate?.id ?? "", text: word, note: null, by: null },
    };
    if (request !== null) {
      const { effect, kind } = request;
      const said = kind === "judge" ? { yes } : { text: kind === "after" ? added : text };
      calls.push(request);
      input = { type: "returned", data: { effect, ...said } };
    }
    step = reduce(plan, state, input);
    records.push(...step.records);
  }
  const ways = records.filter((record) => record.type === "routed").map(({ data: way }) => way);
  const judged = calls.filter(({ kind }) => kind === "judge").length;
  return { state: step.state, records, calls, ways, judged };
}

await test("lists of both kinds in every order take the edge the model takes, and ask only for the others", () => {
  // The entries of a list: one whose line holds, one whose line does not, and one that is judged.
  const kinds = ["holds", "differs", "judged"];
  /** @type {string[][]} */
  let lists = [[]];
  const every = [];
  for (let length = 1; length <= 4; length++) {
    lists = lists.flatMap((list) => kinds.map((kind) => [...list, kind]));
    every.push(...lists);
  }
  assert.equal(every.length, 3 + 9 + 27 + 81);
  for (const list of every) {
    for (const yes of [true, false]) {
      const to = list.map((kind, index) =>
        edge(`s${index}`, { holds: "failed", differs: "passed" }[kind]),
      );
      const targets = Object.fromEntries(list.map((_, index) => [`s${index}`, leaf({})]));
      const plan = planOf({ make: leaf({ after: "tests", to }), ...targets });
      const { ways, judged, state } = play(plan, { added: "failed\nline 3", yes });

      const taken = list.findIndex((kind) => kind === "holds" || (kind === "judged" && yes));
      const passed = taken === -1 ? list : list.slice(0, taken + 1);
      const what = `${list.join(", ")} with a judge that says ${yes}`;
      assert.equal(judged, passed.filter((kind) => kind === "judged").length, what);
      if (taken === -1) {
        assert.deepEqual([state.status, state.error?.code, ways.length], ["failed", "worker", 1]);
        const compared = list.includes("differs");
        assert.equal(state.error?.message.endsWith('"failed"'), compared, what);
        continue;
      }
      const says = list[taken] === "holds" ? { says: "failed" } : {};
      const way = { from: "make", to: `s${taken}`, edge: taken, visit: 1, ...says };
      assert.deepEqual(ways[1], way, what);
    }
  }
});

await test("the first line is compared letter for letter, less the white space at its end", () => {
  /** @type {[string, boolean][]} */
  const lines = [
    ["failed", true],
    ["failed\nand more", true],
    ["failed\r\nand more", true],
    ["failed \t\u00a0\u3000\n", true],
    ["failed\n\nfailed", true],
    [" failed", false],
    ["Failed", false],
    ["failed.", false],
    ["**failed**", false],
    ["\nfailed", false],
    ["failed\rand more", false],
    ["failed\u2028and more", false],
    ["fail", false],
    ["", false],
    [" ", false],
  ];
  const to = [edge("end", "failed")];
  for (const [line, holds] of lines) {
    const status = holds ? "completed" : "failed";
    const what = JSON.stringify(line);
    const worker = play(planOf({ make: leaf({ to }) }), { text: line });
    assert.equal(worker.state.status, status, `${what} as the text of the worker`);
    // With a step after the worker its line counts alone, also when it is empty.
    const plan = planOf({ make: leaf({ to, after: "tests" }) });
    const step = play(plan, { text: "failed", added: line });
    assert.equal(step.state.status, status, `${what} as what was added`);
    const other = play(plan, { text: line, added: "passed" });
    assert.equal(other.state.status, "failed", "the text of the worker is not looked at");
    assert.equal(worker.judged + step.judged + other.judged, 0);
    assert.deepEqual(
      step.calls.map(({ effect }) => effect),
      ["t.1", "t.2"],
      "no effect is used",
    );
  }
});

await test("a line with white space at its start holds for the same line", () => {
  const plan = planOf({ make: leaf({ to: [edge("end", "  failed twice")] }) });
  assert.equal(play(plan, { text: "  failed twice \nx" }).state.status, "completed");
  assert.equal(play(plan, { text: "failed twice" }).state.status, "failed");
});

await test("when no entry holds, the message ends with the line compared, as JSON and at most 200 characters of it", () => {
  /** @type {[string, string][]} */
  const shown = [
    ["**Approved**  \nnot this", '"**Approved**"'],
    ['say "no"\\', String.raw`"say \"no\"\\"`],
    ["", '""'],
    ["x".repeat(200), `"${"x".repeat(200)}"`],
    [`${"x".repeat(200)}y`, `"${"x".repeat(200)}"`],
    ['"'.repeat(300), `"${'\\"'.repeat(200)}"`],
  ];
  for (const [text, end] of shown) {
    const listed = [edge("end", "approved"), edge("make", undefined)];
    const { state } = play(planOf({ make: leaf({ to: listed }) }), { text, yes: false });
    const message = state.error?.message ?? "";
    assert.ok(message.startsWith("no condition of make held"), message);
    assert.equal(message.slice(-end.length - 1), ` ${end}`);
  }
  const plain = play(planOf({ make: leaf({ to: [edge("end")] }) }), { yes: false });
  assert.equal(plain.state.error?.message, "no condition of make held", "nothing was compared");
});

await test("a stage that leads to itself does so without a judgment until the visit limit", () => {
  const to = [edge("make", "failed"), edge("end", "passed")];
  const plan = planOf({ make: leaf({ before: "notes", after: "tests", to }) });
  const { state, records, judged, calls } = play(plan, { added: "failed" });
  assert.deepEqual([state.status, state.error?.code, state.visit], ["failed", "limit", 32]);
  assert.equal(records.filter(({ type }) => type === "entered").length, 32);
  assert.deepEqual([calls.length, judged], [32 * 3, 0]);
  assert.equal(state.effects, calls.length, "a comparison uses no effect");
  assert.equal(play(plan, { added: "passed" }).state.visit, 1);
});

await test("a scope stage is left with the line of the last visit in it, and a leaf in it leads out by one", () => {
  for (const after of ["tests", undefined]) {
    const way = [edge("end", "passed"), edge("make", "failed")];
    const plan = planOf({
      make: leaf({ to: [{ stage: "part", when: null }] }),
      part: {
        ...leaf({ to: [edge("make", "failed"), edge("last", "passed")] }),
        start: [{ stage: "inside", when: null }],
      },
      inside: { ...leaf({ ...(after && { after }), to: way.slice(0, 1) }), scope: "part" },
      last: leaf({}),
    });
    delete plan.stages.part?.prompt;
    const { ways, judged, state } = play(plan, { text: "passed", added: "passed \nall" });
    assert.deepEqual(ways.slice(2), [
      { from: "start", to: "inside", edge: 0, visit: 1, scope: "part" },
      { from: "inside", to: "end", edge: 0, visit: 2, says: "passed", scope: "part" },
      { from: "part", to: "last", edge: 1, visit: 3, says: "passed" },
      { from: "last", to: "end", edge: 0, visit: 4 },
    ]);
    assert.deepEqual([judged, state.status], [0, "completed"]);
  }
});

await test("an answer at a gate between the result and the comparison changes neither", () => {
  const gates = [{ name: "review", prompt: "Good?", when: null, outputs: "go | failed" }];
  const to = [edge("end", "passed"), edge("other", "failed"), edge("last")];
  const plan = planOf({
    make: leaf({ after: "tests", gates, to }),
    other: leaf({}),
    last: leaf({}),
  });
  const { ways, judged } = play(plan, { added: "passed", word: "failed" });
  const { visit, ...way } = /** @type {JsonObject} */ (ways[1]);
  assert.deepEqual([visit, way], [1, { from: "make", to: "end", edge: 0, says: "passed" }]);
  assert.equal(judged, 0);
});

/** @param {string} entry @param {string} [begin] @param {string} [gate] @returns {string} */
const flow = (entry, begin = "make", gate = "") => `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
  start: {to: ${begin}}
  stages:
    make:
      worker: lead
      prompt: Make it.
      ${EXTENSION}: {after: sound}${gate}
      to:
        - ${entry}
        - {stage: end, when: The rest.}
    part:
      worker: maker
      start: {to: [{stage: inside, when: Go on.}]}
      stages:
        inside: {worker: maker, prompt: Work inside., to: end}
      to:
        - ${entry}
        - {stage: end, when: The rest.}
    show:
      worker: lead
      prompt: Show it.
      gates: {review: {prompt: Good?, outputs: go}}
      to: end
`;
/** @param {string} words */
const saying = (words) => flow(`{stage: show, when: It failed., ${EXTENSION}: ${words}}`);
const STAGES = "factory.yaml.blueprint.stages";

await test("an entry of the to of a leaf or a scope stage holds a line in the plan only when it says one", async () => {
  const root = await scratch();
  const stagesOf = async (/** @type {string} */ yaml) =>
    (await compile(await factory(root, yaml))).plan.stages;
  for (const [words, says] of [
    ["{says: failed}", "failed"],
    ['{says: "true"}', "true"],
    ['{says: "  two words"}', "  two words"],
  ]) {
    const { make, part } = await stagesOf(saying(String(words)));
    const to = [
      { stage: "show", when: "It failed.", says },
      { stage: "end", when: "The rest." },
    ];
    assert.equal(JSON.stringify(make?.to), JSON.stringify(to));
    assert.deepEqual(part?.to, to);
  }
  for (const words of [
    "failed",
    "{}",
    "[failed]",
    "{says: }",
    "{says: null}",
    "{says: true}",
    "{says: 7}",
    "{says: [failed]}",
    '{says: ""}',
    '{says: " "}',
    '{says: "failed "}',
    '{says: "failed\\r"}',
    '{says: "failed\\n"}',
    '{says: "failed\\nmore"}',
    '{says: "failed\\rmore"}',
    "{says: failed, after: sound}",
    "{after: sound}",
    "",
  ]) {
    await assert.rejects(stagesOf(saying(words)), (error) => {
      assert.equal(Object(error).path, `${STAGES}.make.to.0.${EXTENSION}`, words);
      return refusal("unsupported")(error);
    });
  }
});

await test("a start, a gate and a leaf take no line, and a start says why", async () => {
  const root = await scratch();
  const plain = "{stage: show, when: It failed.}";
  const begin = `[{stage: make, when: Go on., ${EXTENSION}: {says: go}}]`;
  const review = `\n      gates: {review: {prompt: Good?, outputs: go, ${EXTENSION}: {says: failed}}}`;
  const inner = flow(plain).replace("when: Go on.}", `when: Go on., ${EXTENSION}: {says: go}}`);
  /** @type {[string, string, RegExp][]} */
  const refused = [
    [flow(plain, begin), `factory.yaml.blueprint.start.to.0.${EXTENSION}`, /\bstart\b/],
    [inner, `${STAGES}.part.start.to.0.${EXTENSION}`, /\bstart\b/],
    [flow(plain, "make", review), `${STAGES}.make.gates.review.${EXTENSION}`, /./],
    [flow(plain).replace("after: sound", "says: failed"), `${STAGES}.make.${EXTENSION}`, /./],
  ];
  for (const [yaml, path, message] of refused) {
    await assert.rejects(compile(await factory(root, yaml)), (error) => {
      assert.equal(Object(error).path, path);
      assert.match(/** @type {Error} */ (error).message, message);
      return refusal("unsupported")(error);
    });
  }
});

await test("a line of 100,000 characters stands once in returned and once in routed", async (t) => {
  const line = "failed".padEnd(100_000, "!");
  const root = await scratch();
  const wired = wiring();
  const sound = Object.assign(async () => ({ text: `${line}\nmore` }), { version: "1" });
  const human = {};
  const api = await open({ ...wired, after: { sound }, home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, saying(`{says: ${line}}`))));
  const events = await until(api, id);
  const having = events.filter(({ data }) => JSON.stringify(data).includes(line));
  assert.deepEqual(
    having.map(({ type, data }) => [type, data.stage ?? data.from]),
    [
      ["returned", "make"],
      ["routed", "make"],
    ],
  );
  assert.equal(JSON.stringify(events).split(line).length, 3);
  assert.equal(events.at(-1)?.type, "gate.opened");
  assert.ok(
    wired.calls.every((call) => call.kind === "work"),
    "nobody was asked",
  );
});
