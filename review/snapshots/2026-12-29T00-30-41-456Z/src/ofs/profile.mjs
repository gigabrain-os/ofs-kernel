import { refuse } from "./fault.mjs";

const FACTORY = "factory.yaml";
const FACTORY_FIELDS = [
  "schemaVersion",
  "name",
  "description",
  "repositories",
  "workerDefaults",
  "blueprint",
];
const STAGE_FIELDS = ["worker", "prompt", "inputs", "outputs", "gates", "to", "x-ref"];
const WORKER_FIELDS = ["description", "workerRole", "model"];
const GATE_WORDS = /^[a-z]+(?: \| [a-z]+)*$/;
// As object keys, whole numbers move ahead of the others and __proto__ names the prototype, so a
// stage or gate under such a name would lose its declared place.
const DISPLACED_NAME = /^(?:0|[1-9]\d*|__proto__)$/;

// Read the supported part of a schema-valid factory.yaml; anything beside it is refused.
/** @param {Mapping} factory @returns {FactoryFile} */
export function supportedFactory(factory) {
  only(factory, FACTORY_FIELDS, FACTORY);
  if (factory.blueprint === undefined) {
    throw refuse("unsupported", "a factory without a blueprint is outside the profile", FACTORY);
  }
  const repositories = listAt(factory.repositories, `${FACTORY}.repositories`).map(
    (entry, index) => {
      const path = `${FACTORY}.repositories.${index}`;
      const repository = mappingAt(entry, path);
      only(repository, ["owner", "name"], path);
      return { owner: textAt(repository.owner, path), name: textAt(repository.name, path) };
    },
  );
  const defaults = mappingAt(factory.workerDefaults, `${FACTORY}.workerDefaults`);
  only(defaults, ["model"], `${FACTORY}.workerDefaults`);
  const model = textAt(defaults.model, `${FACTORY}.workerDefaults.model`);
  return {
    repositories,
    workerDefaults: { model },
    blueprint: supportedBlueprint(factory.blueprint),
  };
}

/** @param {Mapping} frontmatter @param {string} label */
export function supportedWorker(frontmatter, label) {
  only(frontmatter, WORKER_FIELDS, label);
}

/** @param {unknown} declared @returns {FactoryFile["blueprint"]} */
function supportedBlueprint(declared) {
  const path = `${FACTORY}.blueprint`;
  const blueprint = mappingAt(declared, path);
  only(blueprint, ["worker", "start", "stages"], path);
  const start = mappingAt(blueprint.start, `${path}.start`);
  only(start, ["to"], `${path}.start`);
  /** @type {Record<string, StageFile>} */
  const stages = {};
  for (const [name, stage] of Object.entries(mappingAt(blueprint.stages, `${path}.stages`))) {
    supportedName(name, `${path}.stages.${name}`);
    stages[name] = supportedStage(
      mappingAt(stage, `${path}.stages.${name}`),
      `${path}.stages.${name}`,
    );
  }
  const to = supportedEdges(start.to, `${path}.start.to`);
  return { worker: localWorker(blueprint.worker, `${path}.worker`), start: { to }, stages };
}

/** @param {Mapping} stage @param {string} path @returns {StageFile} */
function supportedStage(stage, path) {
  only(stage, STAGE_FIELDS, path);
  if (typeof stage.prompt !== "string") {
    throw refuse("unsupported", "a leaf prompt is inline text", `${path}.prompt`);
  }
  const to = supportedEdges(stage.to, `${path}.to`);
  /** @type {Record<string, GateFile>} */
  const gates = {};
  const declared = stage.gates === undefined ? {} : mappingAt(stage.gates, `${path}.gates`);
  for (const [name, gate] of Object.entries(declared)) {
    const at = `${path}.gates.${name}`;
    supportedName(name, at);
    gates[name] = supportedGate(mappingAt(gate, at), at, Array.isArray(to));
  }
  return {
    worker: localWorker(stage.worker, `${path}.worker`),
    prompt: stage.prompt,
    inputs: optionalTextAt(stage.inputs, `${path}.inputs`),
    outputs: optionalTextAt(stage.outputs, `${path}.outputs`),
    check: supportedCheck(stage["x-ref"], `${path}.x-ref`),
    gates,
    to,
  };
}

// The one extension of the profile: x-ref names a host check and carries nothing else.
/** @param {unknown} reference @param {string} path @returns {string | null} */
function supportedCheck(reference, path) {
  if (reference === undefined) return null;
  const check =
    isMapping(reference) && Object.keys(reference).join() === "check" ? reference.check : null;
  if (typeof check !== "string" || check.trim() === "") {
    throw refuse("unsupported", "x-ref names one host check as {check: NAME}", path);
  }
  return check;
}

/** @param {Mapping} gate @param {string} path @param {boolean} conditional @returns {GateFile} */
function supportedGate(gate, path, conditional) {
  only(gate, ["prompt", "when", "outputs"], path);
  const outputs = textAt(gate.outputs, `${path}.outputs`);
  const words = outputs.split(" | ");
  if (!GATE_WORDS.test(outputs) || new Set(words).size !== words.length) {
    const form = "gate outputs are distinct lowercase words joined by ' | '";
    throw refuse("unsupported", form, `${path}.outputs`);
  }
  if (words.length > 1 && !conditional) {
    const reason = "several gate words need an ordered list of conditions on the stage";
    throw refuse("unsupported", reason, `${path}.outputs`);
  }
  const when = optionalTextAt(gate.when, `${path}.when`);
  return { prompt: textAt(gate.prompt, `${path}.prompt`), when, outputs };
}

/** @param {unknown} edges @param {string} path @returns {EdgesFile} */
function supportedEdges(edges, path) {
  if (typeof edges === "string") return edges;
  return listAt(edges, path).map((entry, index) => {
    const edge = mappingAt(entry, `${path}.${index}`);
    only(edge, ["stage", "when"], `${path}.${index}`);
    const stage = textAt(edge.stage, `${path}.${index}.stage`);
    return { stage, when: textAt(edge.when, `${path}.${index}.when`) };
  });
}

// A worker is named by its directory under workers/; a shared reference is warp/ROSTER/NAME@VERSION.
/** @param {unknown} value @param {string} path @returns {string} */
function localWorker(value, path) {
  const worker = textAt(value, path);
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

/** @param {unknown} value @returns {value is Mapping} */
function isMapping(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @param {string} path @returns {Mapping} */
function mappingAt(value, path) {
  if (!isMapping(value)) throw refuse("invalid", "a mapping belongs here", path);
  return value;
}

/** @param {unknown} value @param {string} path @returns {unknown[]} */
function listAt(value, path) {
  if (!Array.isArray(value)) throw refuse("invalid", "a list belongs here", path);
  return value;
}

/** @param {unknown} value @param {string} path @returns {string} */
function textAt(value, path) {
  if (typeof value !== "string") throw refuse("invalid", "text belongs here", path);
  return value;
}

/** @param {unknown} value @param {string} path @returns {string | null} */
function optionalTextAt(value, path) {
  return value === undefined ? null : textAt(value, path);
}
