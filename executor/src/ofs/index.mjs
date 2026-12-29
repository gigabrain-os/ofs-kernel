import { resolve } from "node:path";
import { refuse } from "./fault.mjs";
import { supportedFactory, supportedWorker } from "./profile.mjs";
import { isFile, readFactory, readPrompt, readWorkers } from "./read.mjs";
import { validator } from "./schema.mjs";

const VERSION = "0.2.0";
const END = "end";
const BLUEPRINT = "factory.yaml.blueprint";

// Translate one supported OFS tree into plain plan data.
/** @param {string} given @returns {Promise<Compiled>} */
export async function compile(given) {
  // Resolving drops a trailing slash, which would make lstat follow a link at the root.
  const dir = resolve(given);
  const declared = await readFactory(dir);
  if (typeof declared.schemaVersion === "string" && declared.schemaVersion !== VERSION) {
    const message = `schemaVersion ${declared.schemaVersion} is outside the profile`;
    throw refuse("unsupported", message, "factory.yaml.schemaVersion");
  }
  const validate = await validator();
  validate("factory", declared, "factory.yaml");
  const factory = supportedFactory(/** @type {DeclaredFactory} */ (declared));
  /** @type {Record<string, WorkerBinding>} */
  const workers = {};
  const foremen = [];
  /** @type {Record<string, string | null | undefined>} */
  const runners = { "factory.yaml.workerDefaults.runner": factory.workerDefaults.runner };
  for (const [name, { frontmatter, body }] of Object.entries(await readWorkers(dir))) {
    const label = `workers/${name}/worker.md`;
    validate("worker", frontmatter, label);
    const declares = /** @type {DeclaredSettings} */ (frontmatter);
    workers[name] = { system: body, ...supportedWorker(declares, factory, label) };
    runners[`${label}.runner`] = declares.runner;
    if (frontmatter.workerRole === "foreman") foremen.push(name);
  }
  // A runner is only checked to be there, as a file of the tree: nothing reads it.
  for (const [path, runner] of Object.entries(runners)) {
    if (typeof runner === "string" && !(await isFile(dir, `runners/${runner}.yaml`))) {
      throw refuse("invalid", `runners/${runner}.yaml is a regular file inside the factory`, path);
    }
  }
  const { blueprint } = factory;
  if (foremen.length !== 1) {
    const found = `${foremen.length} of the local workers declare workerRole: foreman`;
    throw refuse("invalid", `a factory has exactly one foreman; ${found}`, "workers");
  }
  if (blueprint.worker !== foremen[0]) {
    throw refuse("invalid", "the root scope is staffed by the foreman", `${BLUEPRINT}.worker`);
  }
  const targets = Object.keys(blueprint.stages);
  /** @type {Record<string, Stage>} */
  const stages = {};
  for (const [name, stage] of Object.entries(blueprint.stages)) {
    const path = `${BLUEPRINT}.stages.${name}`;
    if (!Object.hasOwn(workers, stage.worker)) {
      throw refuse("invalid", `worker ${stage.worker} has no workers/ directory`, `${path}.worker`);
    }
    requireTargets(stage.to, [...targets, END], path);
    // A prompt kept in a file is read once, here, and held as inline text would be.
    const { prompt } = stage;
    const text =
      typeof prompt === "string" ? prompt : await readPrompt(dir, prompt.file, `${path}.prompt`);
    stages[name] = { ...stage, prompt: text };
  }
  const { start } = blueprint;
  requireTargets(start, targets, `${BLUEPRINT}.start`);
  if (!reachesEnd(start, stages)) {
    throw refuse("invalid", "end is reachable from start", `${BLUEPRINT}.start.to`);
  }
  const { repositories } = factory;
  const plan = { worker: blueprint.worker, start, stages, workspace: repositories.length > 0 };
  return { plan, workers, repositories };
}

/** @param {Edge[]} edges @param {string[]} targets @param {string} path */
function requireTargets(edges, targets, path) {
  const stray = edges.find((edge) => !targets.includes(edge.stage));
  if (stray !== undefined) {
    const message = `${stray.stage} is no target here; the targets are ${targets.join(", ")}`;
    throw refuse("invalid", message, `${path}.to`);
  }
}

/** @param {Edge[]} start @param {Record<string, Stage>} stages @returns {boolean} */
function reachesEnd(start, stages) {
  const seen = new Set();
  const open = start.map((edge) => edge.stage);
  for (let name = open.pop(); name !== undefined; name = open.pop()) {
    if (name === END) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    open.push(...(stages[name]?.to ?? []).map((edge) => edge.stage));
  }
  return false;
}
