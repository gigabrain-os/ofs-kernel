import { refuse } from "./fault.mjs";

// The one extension of the profile: what a leaf or an edge may add to OFS stands under this key.
export const EXTENSION = "x-ofs";
const FACTORY = "factory.yaml";
const SETTINGS = ["model", "harness", "runner", "secrets", "mcpServers", "hooks"];
const FACTORY_FIELDS = ["schemaVersion", "name", "description", "repositories", "blueprint"];
const ROOT_SETTINGS = ["secrets", "mcpServers", "hooks", "networkPolicy", "workerDefaults"];
const WAIT_FIELDS = ["worker", "prompt", "gates", "to", EXTENSION];
const STAGE_FIELDS = [...WAIT_FIELDS, "inputs", "outputs"];
const BLUEPRINT_FIELDS = ["worker", "start", "stages", EXTENSION];
const SCOPE_FIELDS = [...BLUEPRINT_FIELDS, "gates", "to", "displayName", "description"];
const WORKER_FIELDS = ["description", "workerRole", ...SETTINGS, "requiredRepos", "networkPolicy"];
const isText = (/** @type {unknown} */ value) => typeof value === "string" && value.trim() !== "";
const isOwn = (/** @type {unknown} */ value) => value === "own";
// What the extension may hold on a scope, on a leaf and on a leaf that waits.
/** @type {Extension} */
const ON_SCOPE = { unattended: (value) => typeof value === "boolean" };
/** @type {Extension} */
const ON_LEAF = { before: isText, after: isText, contextWindow: isOwn, folder: isOwn, ...ON_SCOPE };
/** @type {Extension} */
const ON_WAIT = { wait: isText, who: isText };
const GATE_WORDS = /^[a-z]+(?: \| [a-z]+)*$/;
// Text of one line that does not end in white space, so the line of a result can equal it.
const LINE = /^.*\S$/;
// As object keys, whole numbers move ahead of the others and __proto__ names the prototype, so a
// stage or gate under such a name would lose its declared place.
const DISPLACED_NAME = /^(?:0|[1-9]\d*|__proto__)$/;

// Read the supported part of a factory.yaml; anything beside it is refused. The schema has
// checked the type of every field read here, so only what the profile adds is checked.
/** @param {DeclaredFactory} factory @returns {FactoryFile} */
export function supportedFactory(factory) {
  only(factory, FACTORY_FIELDS.concat(ROOT_SETTINGS), FACTORY);
  const { repositories, workerDefaults, blueprint } = factory;
  if (blueprint === undefined) {
    throw refuse("unsupported", "a factory without a blueprint is outside the profile", FACTORY);
  }
  for (const [index, repository] of repositories.entries()) {
    only(repository, ["owner", "name"], `${FACTORY}.repositories.${index}`);
  }
  only(workerDefaults, SETTINGS, `${FACTORY}.workerDefaults`);
  supportedSettings(factory, FACTORY, repositories);
  supportedSettings(workerDefaults, `${FACTORY}.workerDefaults`, repositories);
  const path = `${FACTORY}.blueprint`;
  only(blueprint, BLUEPRINT_FIELDS, path);
  const { unattended } = supportedExtension(blueprint, path, ON_SCOPE);
  const scope = supportedScope(blueprint, path, unattended);
  const worker = localWorker(blueprint.worker, `${path}.worker`);
  // Each repository is held as owner, then name, however the file orders them.
  const held = repositories.map(({ owner, name }) => ({ owner, name }));
  return { ...factory, repositories: held, blueprint: { worker, ...scope } };
}

// The start edges and the stages of one scope: the blueprint, or a scope stage at any depth. What
// it says of unattended holds inside it for all that says nothing itself.
/** @param {DeclaredScope} scope @param {string} path @param {boolean} [unattended] @returns {ScopeFile} */
function supportedScope(scope, path, unattended) {
  only(scope.start, ["to"], `${path}.start`);
  /** @type {Record<string, StageFile>} */
  const stages = {};
  for (const [name, stage] of Object.entries(scope.stages)) {
    supportedName(name, `${path}.stages.${name}`);
    stages[name] = supportedStage(stage, `${path}.stages.${name}`, unattended);
  }
  return { start: supportedEdges(scope.start.to, `${path}.start.to`, true), stages };
}

// The model binding and the effective settings of a worker. One rule serves every field: a
// declared value replaces the level above whole, and an omitted or null one takes it.
/** @param {DeclaredSettings} worker @param {FactoryFile} factory @param {string} label @returns {Omit<WorkerBinding, "system">} */
export function supportedWorker(worker, factory, label) {
  only(worker, WORKER_FIELDS, label);
  supportedSettings(worker, label, factory.repositories);
  const { workerDefaults: defaults } = factory;
  // A worker that declares a model or a harness takes nothing of the default's choice.
  const own = (worker.model ?? worker.harness) === undefined ? defaults : worker;
  const harness = own.harness === undefined ? null : whole(own.harness, `${label}.harness`);
  const model = own.model ?? harness?.model;
  if (model === undefined) {
    throw refuse("invalid", "no level declares a model or a harness for this worker", label);
  }
  const settings = {
    harness,
    runner: inherit(null, worker.runner, defaults.runner),
    secrets: inherit([], worker.secrets, defaults.secrets, factory.secrets),
    mcpServers: inherit({}, worker.mcpServers, defaults.mcpServers, factory.mcpServers),
    hooks: [...inherit([], worker.hooks, defaults.hooks), ...inherit([], factory.hooks)],
    networkPolicy: inherit(null, worker.networkPolicy, factory.networkPolicy),
  };
  return { model, settings };
}

/** @type {Inherit} */
const inherit = (none, ...levels) => levels.find((value) => (value ?? null) !== null) ?? none;

// A harness is handed on whole or not at all; the sparse override of OFS is left out.
/** @param {DeclaredHarness} harness @param {string} path @returns {Harness} */
function whole({ type, model, reasoningLevel = null, auth = null, ...rest }, path) {
  if (typeof type !== "string" || typeof model !== "string") {
    throw refuse("unsupported", "a harness has a type and a model", path);
  }
  return { type, model, reasoningLevel, auth, ...rest };
}

// What the profile adds to the schema for the settings written at one level, where they are
// written: no reference out of the tree, and no repository the factory does not declare. What
// lies inside a value that is handed on is the enforcing function's to judge.
/** @param {DeclaredSettings} level @param {string} path @param {Repository[]} repositories */
function supportedSettings(level, path, repositories) {
  const { model, harness, runner, hooks = [], requiredRepos = [] } = level;
  if ((model ?? harness?.model)?.startsWith("router:")) {
    const field = harness === undefined ? "model" : "harness.model";
    throw refuse("unsupported", "a model router is outside the profile", `${path}.${field}`);
  }
  if (runner?.includes("/")) {
    throw refuse("unsupported", "a shared runner is outside the profile", `${path}.runner`);
  }
  // An entry of requiredRepos is read here and dropped, so an extension key on it is refused.
  /** @param {DeclaredRepository | undefined} named @param {string} at @param {boolean} [read] */
  const declared = (named, at, read) => {
    if (read && named) only(named, ["owner", "name"], at);
    if (named?.codeForge !== undefined) {
      throw refuse("unsupported", "a code forge is outside the profile", `${at}.codeForge`);
    }
    if (named && !repositories.some((r) => r.owner === named.owner && r.name === named.name)) {
      throw refuse("invalid", "the factory declares no such repository", at);
    }
  };
  hooks.forEach((hook, index) => declared(hook.repository, `${path}.hooks.${index}.repository`));
  requiredRepos.forEach((entry, index) => declared(entry, `${path}.requiredRepos.${index}`, true));
}

/** @param {DeclaredStage} stage @param {string} path @param {boolean} [around] @returns {StageFile} */
function supportedStage(stage, path, around) {
  // Past the schema a stage with stages is a scope stage, which has a start and no call of its
  // own; every other stage is a leaf, whose prompt is text or names a file.
  const { prompt, start, stages, inputs = null, outputs = null } = stage;
  const scope = start !== undefined && stages !== undefined ? { start, stages } : null;
  only(stage, scope === null ? STAGE_FIELDS : SCOPE_FIELDS, path);
  if (typeof prompt === "object") only(prompt, ["file"], `${path}.prompt`);
  const to = supportedEdges(stage.to, `${path}.to`);
  const gates = Object.entries(stage.gates ?? {}).map(([name, gate]) => {
    supportedName(name, `${path}.gates.${name}`);
    return supportedGate(name, gate, `${path}.gates.${name}`, typeof stage.to !== "string");
  });
  const waits = Object.hasOwn(Object(stage[EXTENSION]), "wait");
  const takes = scope !== null ? ON_SCOPE : waits ? ON_WAIT : ON_LEAF;
  const { unattended = around, ...added } = supportedExtension(stage, path, takes);
  // A stage that waits has no turn to hand them to.
  if (waits) only(stage, WAIT_FIELDS, path);
  const worker = localWorker(stage.worker, `${path}.worker`);
  const held = { inputs, outputs, ...added, gates, to };
  if (scope !== null) return { worker, ...held, ...supportedScope(scope, path, unattended) };
  return { worker, prompt, ...held, ...(unattended && { unattended }) };
}

// What the extension of this place holds, in the order the plan has its fields.
/** @param {DeclaredScope | DeclaredStage} place @param {string} path @param {Extension} takes @returns {Extended} */
function supportedExtension({ [EXTENSION]: extension }, path, takes) {
  if (extension === undefined) return {};
  const given = Object(extension);
  const names = Object.keys(given);
  const fits = names.every((name) => Object.hasOwn(takes, name) && takes[name]?.(given[name]));
  if (!fits || names.length === 0) {
    const leaf =
      "before: NAME, after: NAME, contextWindow: own, folder: own and unattended, or wait: NAME and who: WHO alone";
    const form = `${EXTENSION} holds ${takes === ON_SCOPE ? "" : `${leaf}; on a scope `}unattended: true or false`;
    throw refuse("unsupported", form, `${path}.${EXTENSION}`);
  }
  const held = Object.keys(takes).filter((name) => names.includes(name));
  return Object.fromEntries(held.map((name) => [name, given[name]]));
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

// An edge list as the plan holds it; one unconditional target is a list of one edge. An edge may
// say the line it is taken with, unless it is one of a start.
/** @param {EdgesFile} edges @param {string} path @param {boolean} [start] @returns {Edge[]} */
function supportedEdges(edges, path, start) {
  if (typeof edges === "string") return [{ stage: edges, when: null }];
  return edges.map((edge, index) => {
    only(edge, ["stage", "when", EXTENSION], `${path}.${index}`);
    const { stage, when, [EXTENSION]: extension } = edge;
    if (extension === undefined) return { stage, when };
    const { says, ...more } = Object(extension);
    if (start || typeof says !== "string" || !LINE.test(says) || Object.keys(more).length > 0) {
      const form = start
        ? "an edge of start says no line, because a start leaves no result"
        : `${EXTENSION} on an edge holds says: LINE, text of one line without white space at its end`;
      throw refuse("unsupported", form, `${path}.${index}.${EXTENSION}`);
    }
    return { stage, when, says };
  });
}

// A worker is named by its directory under workers/; a shared reference is warp/ROSTER/NAME@VERSION.
/** @param {string} worker @param {string} path @returns {string} */
function localWorker(worker, path) {
  if (worker.includes("/")) {
    throw refuse("unsupported", "a shared worker reference is outside the profile", path);
  }
  return worker;
}

/** @param {Mapping} object @param {string[]} supported @param {string} path */
function only(object, supported, path) {
  const extra = Object.keys(object).find((key) => !supported.includes(key));
  if (extra === undefined) return;
  const what = extra.startsWith("x-")
    ? `this extension is unknown here; a stage, an edge and the blueprint take ${EXTENSION}`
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
