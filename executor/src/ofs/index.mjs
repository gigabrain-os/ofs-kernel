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
  /** @type {Record<string, Stage>} */
  const stages = {};
  // Every scope is judged alone and its stages join the one map, each naming the scope stage
  // directly around it. `staff` holds the workers of the scopes around a stage, the foreman first.
  /** @param {ScopeFile} scope @param {string[]} staff @param {string} at @param {string} [inside] */
  const flatten = async (scope, staff, at, inside) => {
    const targets = Object.keys(scope.stages);
    for (const [name, { stages: inner, worker, prompt, ...rest }] of Object.entries(scope.stages)) {
      const path = `${at}.stages.${name}`;
      if (!Object.hasOwn(workers, worker)) {
        throw refuse("invalid", `worker ${worker} has no workers/ directory`, `${path}.worker`);
      }
      requireTargets(rest.to, [...targets, END], path);
      if (Object.hasOwn(stages, name)) {
        throw refuse("invalid", `the blueprint has two stages named ${name}`, path);
      }
      // Inside a nested scope nothing is staffed by the foreman, and a scope stage at any depth
      // by none of the workers around it.
      const around = inner === undefined ? staff.slice(0, inside === undefined ? 0 : 1) : staff;
      if (around.includes(worker)) {
        const message = `worker ${worker} staffs a scope around this stage`;
        throw refuse("invalid", message, `${path}.worker`);
      }
      // A prompt kept in a file is read once, here, and held as inline text would be.
      const text =
        typeof prompt === "object" ? await readPrompt(dir, prompt.file, `${path}.prompt`) : prompt;
      const stage = text === undefined ? { worker, ...rest } : { worker, prompt: text, ...rest };
      stages[name] = inside === undefined ? stage : { ...stage, scope: inside };
      if (inner !== undefined && rest.start !== undefined) {
        await flatten({ start: rest.start, stages: inner }, [...staff, worker], path, name);
      }
    }
    requireTargets(scope.start, targets, `${at}.start`);
    if (!reachesEnd(scope.start, scope.stages)) {
      throw refuse("invalid", "end is reachable from start", `${at}.start.to`);
    }
  };
  await flatten(blueprint, [blueprint.worker], BLUEPRINT);
  const { repositories } = factory;
  const { worker, start } = blueprint;
  const plan = { worker, start, stages, workspace: repositories.length > 0 };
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

/** @param {Edge[]} start @param {Record<string, { to: Edge[] }>} stages @returns {boolean} */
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
