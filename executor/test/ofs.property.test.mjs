// Properties of the compiler over generated factories (PROFILE.md): a factory inside the profile
// compiles to the plan its files declare, whether a prompt is inline or kept in a file and
// whatever other resources lie beside it, and one change that leaves the profile is refused by
// the host as invalid, unsupported or unbound before any function is called.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as fc from "fast-check";
import { stringify } from "yaml";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import { settings } from "./property.mjs";
import { EXTENSION, refusal, scratch, turns, wiring } from "./support.mjs";

const NAMES = ["alpha", "beta", "gamma", "delta"];
const GATES = ["first", "second", "third"];
const RESOURCES = ["skills", "automations", "runners", "webhooks", "scorers", "benchmarks"];
// The settings of a worker in a factory that declares none.
const UNSET = {
  harness: null,
  runner: null,
  secrets: [],
  mcpServers: {},
  hooks: [],
  networkPolicy: null,
};
const condition = fc.constantFrom("It holds.", "It is ready.", "More is needed.");
const maybe = /** @param {string[]} texts */ (...texts) =>
  fc.option(fc.constantFrom(...texts), { nil: undefined });

/** @param {string[]} targets @param {boolean} conditional @returns {fc.Arbitrary<StageSpec>} */
function stageArb(targets, conditional) {
  const words = conditional ? ["go", "go | redo", "keep | drop | hold"] : ["go"];
  const gate = fc.record({
    prompt: fc.constantFrom("Good?", "Sure?"),
    when: fc.option(condition, { nil: undefined }),
    outputs: fc.constantFrom(...words),
  });
  const says = fc.constantFrom("failed", "  two words", "true", "**no**: 7");
  const edge = { stage: fc.constantFrom(...targets), when: condition, says };
  const to = conditional
    ? fc.array(fc.record(edge, { requiredKeys: ["stage", "when"] }), {
        minLength: 1,
        maxLength: 3,
      })
    : fc.constantFrom(...targets);
  const stage = fc.record({
    worker: fc.constantFrom("lead", "hand", "aide"),
    prompt: fc.constantFrom("Do it.", "Look at it:\n  closely."),
    filed: fc.boolean(),
    inputs: maybe("Some text.", "A list."),
    outputs: maybe("Some text.", "A list."),
    before: maybe("notes"),
    after: maybe("sound"),
    contextWindow: fc.constantFrom(undefined, /** @type {const} */ ("own")),
    folder: fc.constantFrom(undefined, /** @type {const} */ ("own")),
    unattended: fc.constantFrom(undefined, true, false),
    wait: fc.constantFrom(undefined, undefined, undefined, "merged"),
    who: maybe("reviewer"),
    gates: fc.array(gate, { maxLength: 3 }),
    to,
  });
  // A leaf that waits has nothing that goes with a turn, and only such a leaf says on whom.
  const [before, after, contextWindow, folder] = [undefined, undefined, undefined, undefined];
  const [inputs, outputs, unattended] = [undefined, undefined, undefined];
  const none = { before, after, contextWindow, folder, inputs, outputs, unattended };
  return stage.map((drawn) =>
    drawn.wait === undefined ? { ...drawn, who: undefined } : { ...drawn, ...none },
  );
}

/** @param {StageSpec["to"]} to @returns {string[]} */
function targetsOf(to) {
  return typeof to === "string" ? [to] : to.map((edge) => edge.stage);
}

/** @param {FactorySpec} spec @returns {boolean} */
function reachesEnd(spec) {
  const seen = new Set();
  const pending = targetsOf(spec.start);
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (name === "end") return true;
    if (seen.has(name)) continue;
    seen.add(name);
    pending.push(...targetsOf(spec.stages[name]?.to ?? []));
  }
  return false;
}

const workerArb = fc.record({
  description: maybe("Does things."),
  model: fc.option(fc.constantFrom("big", null), { nil: undefined }),
  body: fc.constantFrom("Work well.\n", "# Title\n\n- *raw*\n", ""),
});

/** @type {fc.Arbitrary<FactorySpec>} */
const specArb = fc
  .integer({ min: 1, max: NAMES.length })
  .chain((count) => {
    const names = NAMES.slice(0, count);
    const stage = fc.boolean().chain((conditional) => stageArb([...names, "end"], conditional));
    const start = fc.oneof(
      fc.constantFrom(...names),
      fc.array(fc.record({ stage: fc.constantFrom(...names), when: condition }), {
        minLength: 1,
        maxLength: 2,
      }),
    );
    return fc.record({
      description: maybe("A factory."),
      repositories: fc.subarray([
        { owner: "acme", name: "tools" },
        { owner: "acme", name: "site" },
      ]),
      model: fc.constantFrom("local", "small"),
      resource: fc.constantFrom(null, null, ...RESOURCES),
      unattended: fc.constantFrom(undefined, true, false),
      workers: fc.record({ lead: workerArb, hand: workerArb, aide: workerArb }),
      start,
      stages: fc.record(Object.fromEntries(names.map((name) => [name, stage]))),
    });
  })
  .filter(reachesEnd);

const PLAIN_WORKER = { description: undefined, model: undefined, body: "" };
// A factory that gives every change below something to change.
/** @type {FactorySpec} */
const PLAIN = {
  description: undefined,
  repositories: [],
  model: "local",
  resource: null,
  unattended: undefined,
  workers: { lead: PLAIN_WORKER, hand: PLAIN_WORKER, aide: PLAIN_WORKER },
  start: "alpha",
  stages: {
    alpha: {
      worker: "hand",
      prompt: "Do it.",
      filed: false,
      inputs: undefined,
      outputs: undefined,
      before: undefined,
      after: undefined,
      contextWindow: undefined,
      folder: undefined,
      unattended: undefined,
      wait: undefined,
      who: undefined,
      gates: [],
      to: "end",
    },
  },
};

/** @param {Record<string, unknown>} object @returns {Record<string, unknown>} */
function defined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

// An edge as a factory writes it: the line it names stands under the key of the extension.
/** @param {DrawnEdge} edge */
const writtenEdge = ({ says, ...edge }) =>
  says === undefined ? edge : { ...edge, [EXTENSION]: { says } };

// The files of a factory as plain data: factory.yaml and the frontmatter and body of each worker.
/** @param {FactorySpec} drawn @returns {FactoryFiles} */
function filesOf(drawn) {
  // A copy, so a change to the files leaves the drawn factory as it was.
  const spec = structuredClone(drawn);
  /** @type {Record<string, unknown>} */
  const stages = {};
  /** @type {Record<string, string>} */
  const prompts = {};
  for (const [name, stage] of Object.entries(spec.stages)) {
    const { before, after, contextWindow, folder, unattended, wait, who, ...more } = stage;
    const { gates, filed, prompt, to, ...rest } = more;
    const extension = defined({ who, wait, unattended, folder, contextWindow, after, before });
    const named = gates.map((gate, index) => [GATES[index], defined(gate)]);
    const file = `stages/${name}.md`;
    if (filed) prompts[file] = prompt;
    stages[name] = defined({
      ...rest,
      prompt: filed ? { file } : prompt,
      to: typeof to === "string" ? to : to.map(writtenEdge),
      [EXTENSION]: Object.keys(extension).length === 0 ? undefined : extension,
      gates: named.length === 0 ? undefined : Object.fromEntries(named),
    });
  }
  const factory = defined({
    schemaVersion: "0.2.0",
    name: "sample",
    description: spec.description,
    repositories: spec.repositories,
    workerDefaults: { model: spec.model },
    blueprint: defined({
      worker: "lead",
      [EXTENSION]: spec.unattended === undefined ? undefined : { unattended: spec.unattended },
      start: { to: spec.start },
      stages,
    }),
  });
  /** @type {FactoryFiles["workers"]} */
  const workers = {};
  for (const [name, { body, ...frontmatter }] of Object.entries(spec.workers)) {
    const role = name === "lead" ? { workerRole: "foreman" } : {};
    workers[name] = { frontmatter: { ...defined(frontmatter), ...role }, body };
  }
  return { factory, workers, prompts, extra: "", directory: spec.resource };
}

/** @param {string} root @param {FactoryFiles} files @returns {Promise<string>} */
async function write(root, files) {
  const dir = await mkdtemp(join(root, "factory-"));
  await writeFile(join(dir, "factory.yaml"), stringify(files.factory) + files.extra);
  for (const [name, { frontmatter, body }] of Object.entries(files.workers)) {
    await mkdir(join(dir, "workers", name), { recursive: true });
    const head = Object.keys(frontmatter).length === 0 ? "" : stringify(frontmatter);
    await writeFile(join(dir, "workers", name, "worker.md"), `---\n${head}---\n${body}`);
  }
  for (const [file, text] of Object.entries(files.prompts)) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), text);
  }
  // What another program keeps in the tree is nothing this compiler could read.
  if (files.directory !== null) {
    await mkdir(join(dir, files.directory, "nightly"), { recursive: true });
    await writeFile(join(dir, files.directory, "nightly", "automation.md"), "not even frontmatter");
    await writeFile(join(dir, files.directory, "box.yaml"), "runner: [");
  }
  return dir;
}

/** @param {StageSpec["to"]} to @returns {Edge[]} */
function edgesOf(to) {
  return typeof to === "string" ? [{ stage: to, when: null }] : to;
}

// What PROFILE.md and BUILD.md 1 and 2 say the files compile to.
/** @param {FactorySpec} spec @returns {Compiled} */
function compiledOf(spec) {
  /** @type {Record<string, Stage>} */
  const stages = {};
  for (const [name, stage] of Object.entries(spec.stages)) {
    stages[name] = {
      worker: stage.worker,
      prompt: stage.prompt,
      inputs: stage.inputs ?? null,
      outputs: stage.outputs ?? null,
      ...(stage.before === undefined ? {} : { before: stage.before }),
      ...(stage.after === undefined ? {} : { after: stage.after }),
      ...(stage.contextWindow === undefined ? {} : { contextWindow: stage.contextWindow }),
      ...(stage.folder === undefined ? {} : { folder: stage.folder }),
      ...(stage.wait === undefined ? {} : { wait: stage.wait }),
      ...(stage.who === undefined ? {} : { who: stage.who }),
      gates: stage.gates.map((gate, index) => {
        return { name: GATES[index] ?? "", ...gate, when: gate.when ?? null };
      }),
      to: edgesOf(stage.to),
      // The word of the leaf counts, else that of the root.
      ...((stage.unattended ?? spec.unattended) ? { unattended: true } : {}),
    };
  }
  /** @type {Record<string, WorkerBinding>} */
  const workers = {};
  for (const [name, { body, model }] of Object.entries(spec.workers)) {
    workers[name] = { system: body, model: model ?? spec.model, settings: UNSET };
  }
  const workspace = spec.repositories.length > 0;
  const plan = { worker: "lead", start: edgesOf(spec.start), stages, workspace };
  return { plan, workers, repositories: spec.repositories };
}

/** @param {FactoryFiles} files @returns {BlueprintData} */
const blueprintOf = (files) => /** @type {BlueprintData} */ (files.factory.blueprint);

/** @param {FactoryFiles} files @param {number} pick @returns {StageData} */
function stageAt(files, pick) {
  const stages = Object.values(blueprintOf(files).stages);
  const stage = stages[pick % stages.length];
  assert.ok(stage);
  return stage;
}

// Give a leaf this extension and take what goes with a turn alone.
/** @param {FactoryFiles} files @param {number} pick @param {unknown} extension @returns {StageData} */
function waitAt(files, pick, extension) {
  const stage = stageAt(files, pick);
  for (const field of ["inputs", "outputs"]) delete stage[field];
  return Object.assign(stage, { [EXTENSION]: extension });
}

// Put an edge with this extension before those of a stage; it adds no condition a gate needs.
/** @param {FactoryFiles} files @param {number} pick @param {unknown} extension */
function sayLine(files, pick, extension) {
  const stage = stageAt(files, pick);
  const said = { stage: "end", when: "It holds.", [EXTENSION]: extension };
  stage.to = [said, ...(Array.isArray(stage.to) ? stage.to : [])];
}

/** @param {FactoryFiles} files @param {number} pick @param {unknown} outputs */
function addGate(files, pick, outputs) {
  const stage = stageAt(files, pick);
  stage.gates = { ...stage.gates, extra: { prompt: "Go on?", outputs } };
}

/** @param {FactoryFiles} files @param {number} pick @returns {boolean} */
function addWordsBesideOneTarget(files, pick) {
  const stages = Object.values(blueprintOf(files).stages);
  const direct = stages.filter((stage) => typeof stage.to === "string");
  if (direct.length === 0) return false;
  const stage = direct[pick % direct.length];
  if (stage === undefined) return false;
  stage.gates = { ...stage.gates, extra: { prompt: "Go on?", outputs: "go | stop" } };
  return true;
}

// Point an edge somewhere else and keep its form, so the target is the only thing that changes.
/** @param {{ to?: EdgesFile }} from @param {string} stage */
function retarget(from, stage) {
  if (typeof from.to === "string") from.to = stage;
  else if (from.to?.[0] !== undefined) from.to[0].stage = stage;
}

/** @param {FactoryFiles} files */
function cutOffEnd(files) {
  const first = Object.keys(blueprintOf(files).stages)[0] ?? "";
  for (const stage of Object.values(blueprintOf(files).stages)) {
    if (typeof stage.to === "string") stage.to = stage.to === "end" ? first : stage.to;
    else for (const edge of stage.to ?? []) if (edge.stage === "end") edge.stage = first;
  }
}

/** @param {FactoryFiles} files @param {string} name @returns {Mapping} */
function frontmatterOf(files, name) {
  const worker = files.workers[name];
  assert.ok(worker);
  return worker.frontmatter;
}

/** @param {FactoryFiles} files @param {number} pick @param {string} file @returns {boolean} */
function movePrompt(files, pick, file) {
  stageAt(files, pick).prompt = { file };
  return true;
}

// One change each, with the refusal the packet names for it. A change returns false where the
// drawn factory gives it nothing to change.
/** @type {[string, FaultCode, (files: FactoryFiles, pick: number) => boolean | void][]} */
const CHANGES = [
  ["another version", "unsupported", (f) => void (f.factory.schemaVersion = "0.1")],
  ["no version", "invalid", (f) => void delete f.factory.schemaVersion],
  ["an unknown root field", "invalid", (f) => void (f.factory.strange = true)],
  ["an unknown root extension", "unsupported", (f) => void (f.factory["x-other"] = true)],
  [
    "hooks that are not strict",
    "unsupported",
    (f) => void (f.factory.hooks = [{ format: "cursor", path: "/hooks", strict: false }]),
  ],
  [
    "a deferred repository",
    "unsupported",
    (f) => void (f.factory.repositories = [{ owner: "acme", name: "late", deferred: true }]),
  ],
  [
    "a code forge on a repository",
    "unsupported",
    (f) => void (f.factory.repositories = [{ owner: "acme", name: "hub", codeForge: "hub" }]),
  ],
  ["no blueprint", "unsupported", (f) => void delete f.factory.blueprint],
  [
    "a shared blueprint",
    "unsupported",
    (f) => void (f.factory.blueprint = { extends: "warp/core@^1" }),
  ],
  ["an extra execution setting", "unsupported", (f) => void (f.factory.networkPolicy = {})],
  ["a duplicate key", "invalid", (f) => void (f.extra = "name: again\n")],
  ["a root staffed by another worker", "invalid", (f) => void (blueprintOf(f).worker = "hand")],
  ["an unknown blueprint field", "invalid", (f) => void (blueprintOf(f).strange = true)],
  ["a start edge to end", "invalid", (f) => retarget(blueprintOf(f).start, "end")],
  ["a start edge to an absent stage", "invalid", (f) => retarget(blueprintOf(f).start, "absent")],
  ["an end that start cannot reach", "invalid", (f) => cutOffEnd(f)],
  ["an edge to an absent stage", "invalid", (f, n) => retarget(stageAt(f, n), "absent")],
  ["a stage staffed by nobody", "invalid", (f, n) => void (stageAt(f, n).worker = "nobody")],
  ["a stage without a worker", "invalid", (f, n) => void delete stageAt(f, n).worker],
  ["a stage without to", "invalid", (f, n) => void delete stageAt(f, n).to],
  ["an unknown stage field", "invalid", (f, n) => void (stageAt(f, n).strange = true)],
  ["an unknown stage extension", "unsupported", (f, n) => void (stageAt(f, n)["x-note"] = "hi")],
  [
    "a shared stage",
    "unsupported",
    (f, n) => {
      const stage = stageAt(f, n);
      for (const field of Object.keys(stage)) if (field !== "to") delete stage[field];
      stage.extends = "warp/core@^1";
    },
  ],
  [
    "a nested scope with the foreman inside",
    "invalid",
    (f, n) => {
      const stage = stageAt(f, n);
      for (const field of ["prompt", "inputs", "outputs", EXTENSION]) delete stage[field];
      stage.start = { to: "inner" };
      stage.stages = { inner: { worker: "lead", prompt: "In.", to: "end" } };
    },
  ],
  [
    "a context window that is not own",
    "unsupported",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { contextWindow: "shared" }),
  ],
  [
    "a folder that is not own",
    "unsupported",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { folder: "shared" }),
  ],
  [
    "a step nobody bound",
    "unbound",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { before: "ghost" }),
  ],
  [
    "a step after the worker nobody bound",
    "unbound",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { after: "ghost" }),
  ],
  [
    "the extension with an argument",
    "unsupported",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { after: "sound", args: [1] }),
  ],
  [
    "a check in place of a step",
    "unsupported",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { check: "sound" }),
  ],
  ["a wait nobody bound", "unbound", (f, n) => void waitAt(f, n, { wait: "ghost" })],
  [
    "a wait with outputs",
    "unsupported",
    (f, n) => void (waitAt(f, n, { wait: "merged" }).outputs = "x"),
  ],
  [
    "a wait with inputs",
    "unsupported",
    (f, n) => void (waitAt(f, n, { wait: "merged" }).inputs = "x"),
  ],
  ["a wait without a name", "unsupported", (f, n) => void waitAt(f, n, { wait: " " })],
  ["a wait on a blank", "unsupported", (f, n) => void waitAt(f, n, { wait: "merged", who: "\n" })],
  ["a wait on no text", "unsupported", (f, n) => void waitAt(f, n, { wait: "merged", who: null })],
  [
    "a wait beside a step",
    "unsupported",
    (f, n) => void waitAt(f, n, { wait: "merged", after: "sound" }),
  ],
  [
    "a wait that is unattended",
    "unsupported",
    (f, n) => void waitAt(f, n, { wait: "merged", unattended: false }),
  ],
  [
    "somebody without a wait",
    "unsupported",
    (f, n) => void waitAt(f, n, { who: "reviewer", after: "sound" }),
  ],
  [
    "a field every object has",
    "unsupported",
    (f, n) => void waitAt(f, n, { constructor: "sound" }),
  ],
  ["unattended as a text", "unsupported", (f, n) => void waitAt(f, n, { unattended: "true" })],
  [
    "a blueprint unattended by a number",
    "unsupported",
    (f) => void (blueprintOf(f)[EXTENSION] = { unattended: 1 }),
  ],
  [
    "a blueprint with an empty extension",
    "unsupported",
    (f) => void (blueprintOf(f)[EXTENSION] = {}),
  ],
  [
    "a blueprint with a step",
    "unsupported",
    (f) => void (blueprintOf(f)[EXTENSION] = { unattended: true, after: "sound" }),
  ],
  ["a line that ends in a space", "unsupported", (f, n) => sayLine(f, n, { says: "failed " })],
  ["a line that is no text", "unsupported", (f, n) => sayLine(f, n, { says: true })],
  ["two lines", "unsupported", (f, n) => sayLine(f, n, { says: "failed\nagain" })],
  ["a line with another field", "unsupported", (f, n) => sayLine(f, n, { says: "a", after: "b" })],
  [
    "a line on an edge of start",
    "unsupported",
    (f) => {
      const [stage = ""] = Object.keys(blueprintOf(f).stages);
      const to = [{ stage, when: "It holds.", [EXTENSION]: { says: "failed" } }];
      blueprintOf(f).start.to = to;
    },
  ],
  [
    "the extension as code",
    "unsupported",
    (f, n) => void (stageAt(f, n)[EXTENSION] = { run: "rm" }),
  ],
  ["a gate answer in prose", "unsupported", (f, n) => addGate(f, n, "go or explain")],
  ["gate words without spaces", "unsupported", (f, n) => addGate(f, n, "go|stop")],
  ["a repeated gate word", "unsupported", (f, n) => addGate(f, n, "go | go")],
  ["several words beside one target", "unsupported", (f, n) => addWordsBesideOneTarget(f, n)],
  [
    "an unknown gate field",
    "invalid",
    (f, n) => {
      const stage = stageAt(f, n);
      stage.gates = { ...stage.gates, extra: { prompt: "Go on?", outputs: "go", strange: true } };
    },
  ],
  ["two foremen", "invalid", (f) => void (frontmatterOf(f, "hand").workerRole = "foreman")],
  [
    "a second foreman in a new worker",
    "invalid",
    (f) => void (f.workers.zed = { frontmatter: { workerRole: "foreman" }, body: "" }),
  ],
  ["no foreman", "invalid", (f) => void delete frontmatterOf(f, "lead").workerRole],
  ["a spawn list", "unsupported", (f) => void (frontmatterOf(f, "hand").spawnableBy = ["lead"])],
  ["a shared worker", "unsupported", (f) => void (frontmatterOf(f, "aide").extends = "warp/a/b@1")],
  [
    "a worker runner without its file",
    "invalid",
    (f) => void (frontmatterOf(f, "aide").runner = "nobox"),
  ],
  ["an unknown worker field", "invalid", (f) => void (frontmatterOf(f, "hand").mood = "good")],
  ["a prompt file that is absent", "invalid", (f, n) => movePrompt(f, n, "stages/none.md")],
  ["a prompt file outside the factory", "invalid", (f, n) => movePrompt(f, n, "../factory.yaml")],
  ["a prompt file that is a directory", "invalid", (f, n) => movePrompt(f, n, "workers/lead")],
  ["a prompt file named in full", "invalid", (f, n) => movePrompt(f, n, join(tmpdir(), "p.md"))],
  [
    "an extension on a prompt file",
    "unsupported",
    (f, n) => void (stageAt(f, n).prompt = { file: "workers/lead/worker.md", "x-as": "text" }),
  ],
  [
    "another key on a prompt file",
    "invalid",
    (f, n) => void (stageAt(f, n).prompt = { file: "workers/lead/worker.md", params: {} }),
  ],
];

await test("a generated factory inside the profile compiles to the plan its files declare", async () => {
  const root = await scratch();
  await fc.assert(
    fc.asyncProperty(specArb, async (spec) => {
      // fast-check draws records without a prototype; the plan is plain JSON data.
      const declared = JSON.parse(JSON.stringify(compiledOf(spec)));
      assert.deepEqual(await compile(await write(root, filesOf(spec))), declared);
    }),
    settings(150),
  );
});

await test("one change that leaves the profile is refused before any function is called", async (t) => {
  const root = await scratch();
  const wired = wiring();
  Object.assign(wired.turn, { folders: true });
  const api = await open({ ...wired, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const bare = await open({ turn: wired.turn, home: join(root, "bare"), human: {} });
  t.after(() => bare.close());
  /** @type {Set<string>} */
  const applied = new Set();
  let key = 0;
  const changeArb = fc.record({ index: fc.nat(CHANGES.length - 1), pick: fc.nat(11) });
  await fc.assert(
    fc.asyncProperty(specArb, changeArb, async (spec, { index, pick }) => {
      const [name, code, change] = CHANGES[index] ?? [];
      assert.ok(name && code && change);
      const files = filesOf(spec);
      fc.pre(change(files, pick) !== false);
      applied.add(name);
      const command = {
        kind: "start",
        key: `k${key++}`,
        dir: await write(root, files),
        request: "r",
      };
      await assert.rejects(api.send(command), refusal(code), name);
      const { before, after, wait } = spec.stages.alpha ?? {};
      if (spec.repositories.length === 0 && (before ?? after ?? wait) === undefined) return;
      // The same factory unchanged, on a host that binds no workspace and no step.
      const unbound = { ...command, dir: await write(root, filesOf(spec)) };
      await assert.rejects(bare.send(unbound), refusal("unbound"), "no binding");
    }),
    // Each change once on the plain factory, then drawn changes on drawn factories.
    { ...settings(400), examples: CHANGES.map((_, index) => [PLAIN, { index, pick: 0 }]) },
  );
  assert.deepEqual(wired.calls, [], "no function was called");
  assert.deepEqual([...applied].toSorted(), CHANGES.map(([name]) => name).toSorted());
  for (const host of [api, bare]) {
    const idle = turns(10).then(() => "idle");
    assert.equal(await Promise.race([host.watch(null).next(), idle]), "idle", "no task began");
  }
});
