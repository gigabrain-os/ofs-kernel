import { resolve } from "node:path";
import { refuse } from "./fault.mjs";
import { supportedFactory, supportedWorker } from "./profile.mjs";
import { readFactory, readWorkers } from "./read.mjs";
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
  const workers = compileWorkers(await readWorkers(dir), factory.workerDefaults.model, validate);
  const { blueprint } = factory;
  const foremen = Object.keys(workers.roles).filter((name) => workers.roles[name] === "foreman");
  if (foremen.length !== 1) {
    const found = `${foremen.length} of the local workers declare workerRole: foreman`;
    throw refuse("invalid", `a factory has exactly one foreman; ${found}`, "workers");
  }
  if (blueprint.worker !== foremen[0]) {
    throw refuse("invalid", "the root scope is staffed by the foreman", `${BLUEPRINT}.worker`);
  }
  const { stages } = blueprint;
  for (const [name, stage] of Object.entries(stages)) {
    const path = `${BLUEPRINT}.stages.${name}`;
    if (!Object.hasOwn(workers.bindings, stage.worker)) {
      throw refuse("invalid", `worker ${stage.worker} has no workers/ directory`, `${path}.worker`);
    }
    requireTargets(stage.to, [...Object.keys(stages), END], path);
  }
  const { start } = blueprint;
  requireTargets(start, Object.keys(stages), `${BLUEPRINT}.start`);
  if (!reachesEnd(start, stages)) {
    throw refuse("invalid", "end is reachable from start", `${BLUEPRINT}.start.to`);
  }
  const { repositories } = factory;
  const plan = { worker: blueprint.worker, start, stages, workspace: repositories.length > 0 };
  return { plan, workers: workers.bindings, repositories };
}

/** @param {Record<string, WorkerFile>} files @param {string} defaultModel @param {SchemaValidator} validate */
function compileWorkers(files, defaultModel, validate) {
  /** @type {Record<string, WorkerBinding>} */
  const bindings = {};
  /** @type {Record<string, unknown>} */
  const roles = {};
  for (const [name, { frontmatter, body }] of Object.entries(files)) {
    const label = `workers/${name}/worker.md`;
    validate("worker", frontmatter, label);
    supportedWorker(frontmatter, label);
    const model = typeof frontmatter.model === "string" ? frontmatter.model : defaultModel;
    bindings[name] = { system: body, model };
    roles[name] = frontmatter.workerRole;
  }
  return { bindings, roles };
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
