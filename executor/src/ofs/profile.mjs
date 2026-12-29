import { refuse } from "./fault.mjs";

const FACTORY = "factory.yaml";
const FACTORY_FIELDS = "schemaVersion name description repositories workerDefaults blueprint".split(
  " ",
);
const STAGE_FIELDS = ["worker", "prompt", "inputs", "outputs", "gates", "to", "x-ref"];
const WORKER_FIELDS = ["description", "workerRole", "model"];
const GATE_WORDS = /^[a-z]+(?: \| [a-z]+)*$/;
// As object keys, whole numbers move ahead of the others and __proto__ names the prototype, so a
// stage or gate under such a name would lose its declared place.
const DISPLACED_NAME = /^(?:0|[1-9]\d*|__proto__)$/;

// Read the supported part of a factory.yaml; anything beside it is refused. The schema has
// checked the type of every field read here, so only what the profile adds is checked.
/** @param {DeclaredFactory} factory @returns {FactoryFile} */
export function supportedFactory(factory) {
  only(factory, FACTORY_FIELDS, FACTORY);
  const { repositories, workerDefaults, blueprint } = factory;
  if (blueprint === undefined) {
    throw refuse("unsupported", "a factory without a blueprint is outside the profile", FACTORY);
  }
  for (const [index, repository] of repositories.entries()) {
    only(repository, ["owner", "name"], `${FACTORY}.repositories.${index}`);
  }
  only(workerDefaults, ["model"], `${FACTORY}.workerDefaults`);
  const path = `${FACTORY}.blueprint`;
  only(blueprint, ["worker", "start", "stages"], path);
  only(blueprint.start, ["to"], `${path}.start`);
  /** @type {Record<string, StageFile>} */
  const stages = {};
  for (const [name, stage] of Object.entries(blueprint.stages)) {
    supportedName(name, `${path}.stages.${name}`);
    stages[name] = supportedStage(stage, `${path}.stages.${name}`);
  }
  const start = supportedEdges(blueprint.start.to, `${path}.start.to`);
  const worker = localWorker(blueprint.worker, `${path}.worker`);
  // Each repository is held as owner, then name, however the file orders them.
  const held = repositories.map(({ owner, name }) => ({ owner, name }));
  return { repositories: held, workerDefaults, blueprint: { worker, start, stages } };
}

/** @param {Mapping} frontmatter @param {string} label */
export function supportedWorker(frontmatter, label) {
  only(frontmatter, WORKER_FIELDS, label);
}

/** @param {DeclaredStage} stage @param {string} path @returns {StageFile} */
function supportedStage(stage, path) {
  only(stage, STAGE_FIELDS, path);
  const { prompt, worker, inputs = null, outputs = null } = stage;
  // Past the schema and the fields above, a stage is a leaf: its prompt is text or names a file.
  if (typeof prompt !== "string") only(prompt, ["file"], `${path}.prompt`);
  const to = supportedEdges(stage.to, `${path}.to`);
  const gates = Object.entries(stage.gates ?? {}).map(([name, gate]) => {
    supportedName(name, `${path}.gates.${name}`);
    return supportedGate(name, gate, `${path}.gates.${name}`, typeof stage.to !== "string");
  });
  const check = supportedCheck(stage["x-ref"], `${path}.x-ref`);
  return {
    worker: localWorker(worker, `${path}.worker`),
    prompt,
    inputs,
    outputs,
    check,
    gates,
    to,
  };
}

// The one extension of the profile: x-ref names a host check and carries nothing else.
/** @param {unknown} reference @param {string} path @returns {string | null} */
function supportedCheck(reference, path) {
  if (reference === undefined) return null;
  const { check, ...rest } = /** @type {Mapping} */ (Object(reference));
  if (typeof check !== "string" || check.trim() === "" || Object.keys(rest).length > 0) {
    throw refuse("unsupported", "x-ref names one host check as {check: NAME}", path);
  }
  return check;
}

/** @param {string} name @param {DeclaredGate} gate @param {string} path @param {boolean} conditional @returns {Gate} */
function supportedGate(name, gate, path, conditional) {
  only(gate, ["prompt", "when", "outputs"], path);
  const { prompt, when = null, outputs } = gate;
  const words = outputs.split(" | ");
  if (!GATE_WORDS.test(outputs) || new Set(words).size !== words.length) {
    const form = "gate outputs are distinct lowercase words joined by ' | '";
    throw refuse("unsupported", form, `${path}.outputs`);
  }
  if (words.length > 1 && !conditional) {
    const reason = "several gate words need an ordered list of conditions on the stage";
    throw refuse("unsupported", reason, `${path}.outputs`);
  }
  return { name, prompt, when, outputs };
}

// An edge list as the plan holds it; one unconditional target is a list of one edge.
/** @param {EdgesFile} edges @param {string} path @returns {Edge[]} */
function supportedEdges(edges, path) {
  if (typeof edges === "string") return [{ stage: edges, when: null }];
  return edges.map((edge, index) => {
    only(edge, ["stage", "when"], `${path}.${index}`);
    return { stage: edge.stage, when: edge.when };
  });
}

// A worker is named by its directory under workers/; a shared reference is warp/ROSTER/NAME@VERSION.
/** @param {string} worker @param {string} path @returns {string} */
function localWorker(worker, path) {
  if (worker.startsWith("warp/")) {
    throw refuse("unsupported", "a shared worker reference is outside the profile", path);
  }
  return worker;
}

/** @param {Mapping} object @param {string[]} supported @param {string} path */
function only(object, supported, path) {
  const extra = Object.keys(object).find((key) => !supported.includes(key));
  if (extra === undefined) return;
  const what = extra.startsWith("x-")
    ? "this extension is unknown here"
    : "this field is outside the profile";
  throw refuse("unsupported", what, `${path}.${extra}`);
}

/** @param {string} name @param {string} path */
function supportedName(name, path) {
  if (DISPLACED_NAME.test(name)) {
    const message = "a whole number or __proto__ as a name is outside the profile";
    throw refuse("unsupported", message, path);
  }
}
