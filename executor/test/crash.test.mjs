import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import * as fc from "fast-check";
import { open } from "../src/host/index.mjs";
import { ASKS, durable, readLog } from "./durable.mjs";
import { settings } from "./property.mjs";
import { EXTENSION, FACTORIES, factory, firstInputs, scratch } from "./support.mjs";

const CHILD = join(import.meta.dirname, "crash-child.mjs");
// Windows ends a killed process at once too, with the exit code 1 and no signal.
const KILLED = process.platform === "win32" ? 1 : "SIGKILL";

/** @param {string} root @param {string} dir @param {CrashPoint} point @param {CrashRun} words @returns {Promise<string | number | null>} */
function runChild(root, dir, point, words) {
  const home = join(root, "home");
  const args = [
    CHILD,
    home,
    dir,
    join(root, "store"),
    JSON.stringify(point),
    JSON.stringify(words),
  ];
  const child = spawn(process.execPath, ["--no-warnings", ...args], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  return new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal ?? code)));
}

// What the journal, the feed consumer and the functions saw, with the names of this run taken out.
/** @param {string} root */
async function observe(root) {
  const store = join(root, "store");
  const api = await open({ ...durable(store), home: join(root, "home"), human: {} });
  const feed = readLog(join(store, "feed.log"));
  // The first task, then the one that continues it: each watch closes after its last event.
  const [id = "", next = ""] = new Set(feed.map((event) => event.id));
  const events = [];
  for (const task of [id, next]) for await (const event of api.watch(task)) events.push(event);
  await api.close();
  /** @param {unknown} value */
  const neutral = (value) => {
    const named = JSON.stringify(value).replaceAll(id, "TASK").replaceAll(next, "NEXT");
    const text = named.replaceAll(JSON.stringify(store).slice(1, -1), "STORE");
    return JSON.parse(
      text.replaceAll(/"(at|since|elapsed)":("[^"]*"|\d+),?/g, "").replaceAll(",}", "}"),
    );
  };
  const calls = readLog(join(store, "calls.log"));
  return {
    events: neutral(events),
    feed: neutral(feed),
    calls: neutral(calls),
    work: neutral(readLog(join(store, "work.log"))),
  };
}

/** @param {import("node:test").TestContext} t @param {string} dir @param {CrashRun} words @param {CrashPoint} [point] */
async function survive(t, dir, words, point) {
  const root = await scratch();
  if (point !== undefined) {
    assert.equal(await runChild(root, dir, point, words), KILLED, JSON.stringify(point));
    assert.ok(existsSync(join(root, "store-died")), `it died at ${JSON.stringify(point)}`);
  }
  assert.equal(await runChild(root, dir, {}, words), 0, `restart after ${JSON.stringify(point)}`);
  return observe(root);
}

// One run of a factory with these gate answers: a task with remarks on it, then a task that
// continues it, each entered where the run says. It is crashed once at every event, around
// every call and after every command, each time restarted: the journal, the feed and the work
// are those of the uninterrupted run.
/** @param {import("node:test").TestContext} t @param {string} dir @param {CrashRun} words */
async function crashEverywhere(t, dir, words) {
  const whole = await survive(t, dir, words);
  assert.equal(whole.events.at(-1).type, "completed");
  const types = whole.events.map((/** @type {TaskEvent} */ event) => `${event.id} ${event.type}`);
  const ended = types.indexOf("TASK completed");
  assert.deepEqual(
    [
      types[ended + 1],
      types[ended + 2],
      types.filter((/** @type {string} */ type) => type.endsWith("annotated")).length >= 4,
    ],
    ["TASK annotated", "NEXT started", true],
    "the run has remarks before and after the end, and a task that continues the first",
  );
  assert.deepEqual(whole.feed, whole.events, "the feed consumer saw the journal");
  assert.equal(
    whole.work.length,
    whole.calls.length,
    "an uninterrupted run calls each function once",
  );
  assert.deepEqual(firstInputs(whole.calls, whole.events), whole.calls);
  // An uninterrupted run sends each command once, and each leaves one of these records first.
  const commands = types.filter((/** @type {string} */ type) =>
    /started|annotated|(gate|wait)\.answered/.test(type),
  );

  /** @type {CrashPoint[]} */
  const points = [
    ...whole.events.map((/** @type {TaskEvent} */ _event, /** @type {number} */ index) => ({
      event: index + 1,
    })),
    ...whole.work.flatMap((/** @type {string} */ _effect, /** @type {number} */ index) => [
      { call: index + 1, stored: false },
      { call: index + 1, stored: true },
    ]),
    // Between two commands the child issues one after the other: after each has returned.
    ...commands.map((/** @type {string} */ _type, /** @type {number} */ index) => ({
      command: index + 1,
    })),
  ];
  t.diagnostic(
    `${points.length} crash points over ${whole.events.length} events, ${whole.work.length} calls and ${commands.length} commands`,
  );
  const runs = await Promise.all(points.map((point) => survive(t, dir, words, point)));
  runs.forEach((run, index) => {
    const at = JSON.stringify(points[index]);
    assert.deepEqual(run.events, whole.events, `same journal after a crash at ${at}`);
    assert.deepEqual(
      run.feed,
      whole.events,
      `the feed resumed without a lost or repeated event at ${at}`,
    );
    assert.deepEqual(run.work, whole.work, `each effect did its work once at ${at}`);
    assert.deepEqual(
      firstInputs(run.calls, run.events, ` at ${at}`),
      whole.calls,
      `each effect was first called with the input of the uninterrupted run at ${at}`,
    );
  });
  const repeated = runs.filter((run) => run.calls.length > whole.calls.length).length;
  assert.ok(
    repeated >= whole.work.length,
    `${repeated} crashes during a call were resumed by effect ID`,
  );
  return points.length;
}

await test("a crash at any commit or dispatch boundary loses nothing and repeats no work", async (t) => {
  const dir = await factory(await scratch(), FACTORIES.checked);
  const points = await crashEverywhere(t, dir, { words: [], stage: null, again: "show" });
  t.diagnostic(`${points} crash points`);
});

const HEAD = `schemaVersion: "0.2.0"\nname: sample\nworkerDefaults: {model: local}\n`;
const EXTENSIONS = [
  null,
  "{after: sound}",
  "{before: notes}",
  "{before: notes, after: sound}",
  "{folder: own, before: notes, after: sound}",
  "{wait: merged, who: reviewer}",
  ASKS,
];
const runArb = fc.record({
  space: fc.boolean(),
  stages: fc.array(fc.record({ child: fc.boolean(), extension: fc.constantFrom(...EXTENSIONS) }), {
    minLength: 1,
    maxLength: 3,
  }),
  back: fc.nat(2),
  words: fc.array(fc.constant("redo"), { maxLength: 2 }),
  // The stage each of the two tasks enters at, or none: then it passes start.to.
  stage: fc.option(fc.nat(2), { nil: null }),
  again: fc.option(fc.nat(2), { nil: null }),
});

/** @type {DrawnChain} */
const PLAIN = {
  space: false,
  stages: [{ child: false, extension: null }],
  back: 0,
  words: [],
  stage: null,
  again: null,
};

/** @type {DrawnChain} */
const WAITS = {
  ...PLAIN,
  stages: [
    { child: true, extension: "{wait: merged, who: reviewer}" },
    { child: false, extension: ASKS },
  ],
  back: 1,
  words: ["redo"],
};

// A chain of stages that ends at a gate; redo sends the task back to one of them.
/** @param {{ space: boolean, stages: { child: boolean, extension: string | null }[], back: number }} run @returns {string} */
function chain({ space, stages, back }) {
  const lines = stages.flatMap(({ child, extension }, index) => {
    const last = index === stages.length - 1;
    return [
      `    s${index}:`,
      `      worker: ${child ? "maker" : "lead"}`,
      `      prompt: ${extension === ASKS ? ASKS : `Do step ${index}.`}`,
      ...(extension === null || extension === ASKS ? [] : [`      ${EXTENSION}: ${extension}`]),
      ...(last ? [] : [`      to: s${index + 1}`]),
    ];
  });
  const repositories = space ? "[{owner: acme, name: tools}]" : "[]";
  return `${HEAD}repositories: ${repositories}
blueprint:
  worker: lead
  start: {to: s0}
  stages:
${lines.join("\n")}
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: s${back % stages.length}, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`;
}

const NESTED = `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: outer}
  stages:
    outer:
      worker: planner
      start:
        to:
          - {stage: inner, when: The plan is ready.}
      stages:
        inner:
          worker: maker
          start: {to: core}
          stages:
            core:
              worker: maker
              prompt: Do the core.
              ${EXTENSION}: {folder: own, before: notes, after: sound}
              to: end
          to: end
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: outer, when: The reviewer answered redo.}
        - {stage: finish, when: The reviewer answered go.}
    finish:
      worker: lead
      prompt: Finish.
      to: end
`;

await test("a crash inside nested scopes loses nothing and repeats no work", async (t) => {
  const planner = "---\ndescription: Plans.\n---\nPlan it.\n";
  const dir = await factory(await scratch(), NESTED, { planner });
  const points = await crashEverywhere(t, dir, { words: [], stage: null, again: "inner" });
  t.diagnostic(`${points} crash points`);
});

await test("generated runs survive a crash at every commit and dispatch boundary", async (t) => {
  const root = await scratch();
  let points = 0;
  await fc.assert(
    fc.asyncProperty(runArb, async (run) => {
      const [stage, again] = [run.stage, run.again].map((entry) => {
        return entry === null ? null : `s${entry % run.stages.length}`;
      });
      const given = { words: run.words, stage: stage ?? null, again: again ?? null };
      t.diagnostic(`first task enters at ${given.stage}, the second at ${given.again}`);
      points += await crashEverywhere(t, await factory(root, chain(run)), given);
    }),
    // The first run is certain to continue a task with no entry stage, the second has a stage that
    // waits and a turn that asks; four more are drawn.
    { ...settings(6), examples: [[PLAIN], [WAITS]] },
  );
  t.diagnostic(`${points} crash points`);
});
