import { fault } from "../engine/reduce.mjs";
import { Runtime, SETTINGS } from "./runtime.mjs";

const STALL = 600_000;
const LONGEST_TIMER = 2 ** 31 - 1;
const DELAY = `a limit is a number of milliseconds from 1 to ${LONGEST_TIMER}`;
const WIRE = "Pass open() the home and the trusted functions API 1 lists.";

/** @param {unknown} options @returns {Promise<Api>} */
export async function open(options) {
  const runtime = new Runtime(bind(options));
  return {
    send: (command, authority) => runtime.send(command, authority),
    read: async (id) => runtime.read(id),
    watch: (id, after = 0) => runtime.watch(id, after),
    close: async () => runtime.close(),
  };
}

// Check what the launcher wired; everything a caller passes to open() is taken as unknown.
/** @param {unknown} options @returns {Bound} */
function bind(options) {
  if (!isObject(options)) throw unwired("open takes one options object", "options");
  const { home, turn, before = {}, after = {}, wait = {}, workspace, limits, human } = options;
  if (typeof home !== "string" || home === "") throw unwired("home is a directory path", "home");
  if (typeof human !== "object" || human === null) {
    throw unwired("human is the object that authorises answers and cancellations", "human");
  }
  /** @param {string} option @param {unknown} given @returns {Record<string, TrustedFunction>} */
  const functions = (option, given) => {
    if (!isObject(given)) throw unwired(`${option} maps each name to a function`, option);
    const named = Object.entries(given).map(([name, fn]) => [
      name,
      trusted(fn, `${option}.${name}`),
    ]);
    return Object.fromEntries(named);
  };
  // What turn says of itself is read here, once: it enforces no settings when it names none.
  const taken = trusted(turn, "turn");
  const { enforces = [] } = taken;
  const names = Array.isArray(enforces) ? [...enforces] : [null];
  if (new Set(names).size !== names.length || names.some((name) => !SETTINGS.includes(name))) {
    throw unwired(`turn.enforces lists distinct names of ${SETTINGS.join(", ")}`, "turn.enforces");
  }
  return {
    home,
    human,
    turn: taken,
    enforces: names,
    folders: taken.folders === true,
    before: functions("before", before),
    after: functions("after", after),
    wait: functions("wait", wait),
    workspace: workspace === undefined ? undefined : trusted(workspace, "workspace"),
    limits: bindLimits(limits),
  };
}

/** @param {unknown} fn @param {string} name @returns {TrustedFunction} */
function trusted(fn, name) {
  if (!isTrusted(fn)) throw unwired(`${name} is a function with a .version string`, name);
  return fn;
}

/** @param {unknown} fn @returns {fn is TrustedFunction} */
function isTrusted(fn) {
  return (
    typeof fn === "function" &&
    "version" in fn &&
    typeof fn.version === "string" &&
    fn.version !== ""
  );
}

/** @param {unknown} limits @returns {Limits} */
function bindLimits(limits = {}) {
  if (!isObject(limits)) throw unwired("limits is {stall?, wall?} in milliseconds", "limits");
  const { stall = STALL, wall } = limits;
  if (!isDelay(stall)) throw unwired(DELAY, "limits.stall");
  if (wall === undefined) return { stall };
  if (!isDelay(wall)) throw unwired(DELAY, "limits.wall");
  return { stall, wall };
}

// A Node timer runs a longer delay as 1 ms, so a limit beyond it would end every call at once.
/** @param {unknown} value @returns {value is number} */
function isDelay(value) {
  return typeof value === "number" && value >= 1 && value <= LONGEST_TIMER;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === "object" && value !== null;
}

/** @param {string} message @param {string} path @returns {Fault} */
function unwired(message, path) {
  return fault("invalid", message, WIRE, path);
}
