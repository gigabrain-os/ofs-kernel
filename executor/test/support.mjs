import { strict as assert } from "node:assert";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const FOREMAN = "---\nworkerRole: foreman\n---\nLead the task.\n";
const HEAD = `schemaVersion: "0.2.0"\nname: sample\nworkerDefaults: {model: local}\n`;

/** The key under which a leaf holds what this profile adds to OFS. */
export const EXTENSION = "x-ofs";

/** For a test that needs what Windows lacks: permission bits, or a limit on the size of a file. */
export const UNIX = { skip: process.platform === "win32" && "Unix only" };

/** Factories written as text so each test shows the input it depends on. */
export const FACTORIES = {
  gated: `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: draft}
  stages:
    draft:
      worker: lead
      prompt: Draft it.
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: draft, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`,
  looping: `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: spin}
  stages:
    spin:
      worker: lead
      prompt: Go round.
      to:
        - {stage: spin, when: Another round is needed.}
        - {stage: end, when: The work is done.}
`,
  checked: `${HEAD}repositories: [{owner: acme, name: tools}]
blueprint:
  worker: lead
  start: {to: make}
  stages:
    make:
      worker: maker
      prompt: Make it.
      ${EXTENSION}: {after: sound}
      to: show
    show:
      worker: lead
      prompt: Show it.
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: make, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`,
};

// Removed when the file has ended: Windows removes no folder with an open file in it.
/** @type {string[]} */
const roots = [];
process.once("exit", () => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 20 });
});

/** @returns {Promise<string>} */
export async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "ofs-test-"));
  roots.push(root);
  return root;
}

/** @param {string} root @param {string} yaml @param {Record<string, string>} [workers] @returns {Promise<string>} */
export async function factory(root, yaml, workers = {}) {
  const dir = await mkdtemp(join(root, "factory-"));
  await writeFile(join(dir, "factory.yaml"), yaml);
  const files = {
    lead: FOREMAN,
    maker: "---\ndescription: Makes things.\n---\nMake it well.\n",
    ...workers,
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, "workers", name), { recursive: true });
    await writeFile(join(dir, "workers", name, "worker.md"), text);
  }
  return dir;
}

/** @type {TurnScript} */
function reply(x) {
  if (x.kind === "work") return { text: `${x.stage} ${x.visit}` };
  const said = Object.values(x.answers).map((answer) => answer.text);
  return { yes: said.some((word) => x.prompt.endsWith(`${word}.`)) };
}

// Trusted functions for tests: work returns "<stage> <visit>", a judge agrees with the gate answer.
/** @param {TurnScript} [script] @returns {Wired} */
export function wiring(script) {
  /** @type {JsonObject[]} */
  const calls = [];
  /** @param {TurnScript} respond @returns {TrustedFunction} */
  const bind = (respond) => {
    return Object.assign(
      /** @param {JsonObject} input @param {AbortSignal} signal @param {Report} report */
      async (input, signal, report) => {
        calls.push(input);
        return respond(/** @type {TrustedInput} */ ({ ...input, signal, report }));
      },
      { version: "1" },
    );
  };
  return {
    calls,
    turn: bind((x) => script?.(x) ?? reply(x)),
    before: { notes: bind((x) => ({ text: `notes ${x.visit}` })) },
    after: { sound: bind((x) => ({ text: `sound ${x.visit}` })) },
    wait: { merged: bind((x) => ({ text: `merged ${x.visit}` })) },
    workspace: bind((x) => ({ dir: join(tmpdir(), `space-${x.task}`) })),
  };
}

/** @param {string} code @returns {(error: unknown) => boolean} */
export function refusal(code) {
  return (error) => {
    assert.ok(error instanceof Error, `a refusal is an Error, got ${String(error)}`);
    const { code: refused, next } = /** @type {Partial<Fault>} */ (error);
    assert.equal(refused, code, error.stack);
    assert.ok(error.message && next, "a refusal says what happened and what to do next");
    return true;
  };
}

// The events of a task after `after`, up to its next gate or its end.
/** @param {Api} api @param {string} id @param {number} [after] @returns {Promise<TaskEvent[]>} */
export async function until(api, id, after = 0) {
  const events = [];
  for await (const event of api.watch(id, after)) {
    if (!("seq" in event)) continue;
    events.push(event);
    if (event.type === "gate.opened") break;
  }
  return events;
}

// Hold the inputs the functions received against the journal. The first call of an effect is
// checked against the requested record that issued it, which the journal wrote before the call
// was made; a call made again must have the input of that first call. Returns the first input
// of each effect, in the order the effects were first called.
/** @param {JsonObject[]} calls @param {TaskEvent[]} events @param {string} [where] @returns {JsonObject[]} */
export function firstInputs(calls, events, where = "") {
  /** @type {Map<unknown, JsonObject>} */
  const first = new Map();
  for (const call of calls) {
    const earlier = first.get(call.effect);
    if (earlier !== undefined) {
      const repeated = `effect ${call.effect} called again has the input of its first call`;
      assert.deepEqual(call, earlier, repeated + where);
      continue;
    }
    first.set(call.effect, call);
    const asked = events.find(
      (event) => event.type === "requested" && event.data.effect === call.effect,
    );
    assert.ok(asked, `effect ${call.effect} was requested in the journal before its call${where}`);
    const { kind, stage, visit, worker, session } = asked.data;
    const place = kind === "workspace" ? {} : { stage, visit };
    const turn = kind === "work" || kind === "judge" ? { kind, worker, session } : {};
    const named = { effect: asked.data.effect, task: asked.id, ...place, ...turn };
    const shown = Object.fromEntries(Object.keys(named).map((field) => [field, call[field]]));
    const issued = `the first call of effect ${call.effect} has what its requested record names`;
    assert.deepEqual(shown, named, issued + where);
  }
  return [...first.values()];
}

// What started records for a task on `plan` that continues the one which ended in this state
// (API.md): the latest results of the stages the plan has, each older than any work of the task.
/** @param {TaskState} ended @param {Plan} plan @returns {Inherited} */
export function inheritedFrom({ chain, dir, last, results }, plan) {
  const kept = Object.entries(results).filter(([name]) => Object.hasOwn(plan.stages, name));
  const older = kept.map(([name, result]) => [name, { ...result, visit: 0 }]);
  return { chain, dir, last, results: Object.fromEntries(older) };
}

/** @param {string} dir @param {string} [key] @returns {JsonObject} */
export function start(dir, key = "start") {
  return { kind: "start", key, dir, request: "do it" };
}

// Let the event loop go round: the host commits and dispatches on its turns, not on a clock.
/** @param {number} [count] */
export async function turns(count = 1) {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setImmediate(resolve));
}

/** @param {() => boolean} ready */
export async function waitFor(ready) {
  while (!ready()) await turns();
}

// As waitFor, for what a wrong host may never do: it fails after more turns than any host needs.
/** @param {() => boolean} ready @param {string} what */
export async function soon(ready, what) {
  for (let turn = 0; turn < 1000 && !ready(); turn++) await turns();
  assert.ok(ready(), what);
}
