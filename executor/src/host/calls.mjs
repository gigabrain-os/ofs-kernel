import { isAbsolute } from "node:path";
import { fault } from "../engine/reduce.mjs";

const FAILED = "Start a new task once the cause is fixed; a failed task is final.";

// Run one trusted function under the stall and wall clocks, which rest while it says that it waits.
// Rejects with timeout when a clock runs out. An aborted call has no clock and reports nothing, and
// settles when the function does.
/** @param {TrustedFunction} fn @param {JsonObject} input @param {CallOptions} options @returns {Promise<unknown>} */
export function call(fn, input, { effect, abort, limits, report }) {
  return new Promise((resolve, reject) => {
    let open = true;
    let first = true;
    let waits = false;
    /** @param {keyof Limits} clock */
    const expire = (clock) => {
      close();
      const message = `the call passed its ${clock} limit of ${limits[clock]} ms`;
      reject(fault("timeout", message, FAILED));
    };
    /** @param {keyof Limits} clock */
    const begin = (clock) =>
      limits[clock] === undefined ? undefined : setTimeout(expire, limits[clock], clock);
    let stall = begin("stall");
    let wall = begin("wall");
    const close = () => {
      open = false;
      clearTimeout(stall);
      clearTimeout(wall);
    };
    /** @type {Report} */
    const progress = (data) => {
      if (!open) return;
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw fault("invalid", "a progress report is a JSON object", "Call report with an object.");
      }
      const waiting = waitingOf(data, effect, first);
      first = false;
      report(data, waiting);
      const waited = waits;
      waits = waiting === null ? waits : waiting.type === "wait.began";
      clearTimeout(stall);
      if (waits) clearTimeout(wall);
      else stall = begin("stall");
      if (waited && !waits) wall = begin("wall");
    };
    abort.signal.addEventListener("abort", close);
    // The function is called at once, so nothing can pause or end the task before it runs.
    // It is closed at the moment its promise settles, so a later report counts for nothing.
    new Promise((done) => done(Promise.resolve(fn(input, abort.signal, progress)).finally(close)))
      .finally(close)
      .then(resolve, reject);
  });
}

/** @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value !== "";

// What a report says of waiting. The first of a call ends the wait it had before a restart or a
// pause, unless it says that it waits.
/** @param {JsonObject} data @param {string} effect @param {boolean} first @returns {Waiting | null} */
function waitingOf({ waiting, by }, effect, first) {
  if (waiting === undefined && !first) return null;
  if (waiting === undefined || waiting === null) {
    const who = waiting === null && isText(by) ? by : null;
    return { type: "wait.ended", data: { effect, by: who } };
  }
  const { for: what, who = null, says = "" } = /** @type {Record<string, unknown>} */ (waiting);
  if (!isText(what) || !(who === null || isText(who)) || typeof says !== "string") {
    const next = "Report {waiting: {for, who?, says?}} with texts, or {waiting: null}.";
    throw fault("invalid", "waiting says for what, on whom and what there is to say", next);
  }
  return { type: "wait.began", data: { effect, for: what, who, says } };
}

// The engine input that records what a trusted function returned; throws when the return is unusable.
/** @param {WorkRequest} request @param {unknown} returned @returns {EngineInput} */
export function outcome(request, returned) {
  const { effect, kind } = request;
  const result = /** @type {Record<string, unknown>} */ (returned ?? {});
  if (kind === "workspace" && typeof result.dir === "string" && isAbsolute(result.dir)) {
    return { type: "prepared", data: { effect, dir: result.dir } };
  }
  if (kind === "judge" && typeof result.yes === "boolean") {
    return { type: "returned", data: { effect, yes: result.yes } };
  }
  if (kind !== "workspace" && kind !== "judge") {
    // A turn that may ask and returns a question has asked, whatever stands beside it.
    const asks = kind === "work" && !request.unattended && result.question !== undefined;
    const said = asks ? questionOf(result.question) : textOf(result.text);
    const usage = kind === "work" && { usage: usageOf(result.usage) };
    if (said !== null) return { type: "returned", data: { effect, ...said, ...usage } };
  }
  const expected = {
    workspace: "{dir} with an absolute path",
    before: "{text}",
    work: "{text}, or {question} with a sentence where somebody is there",
    wait: "{text}",
    after: "{text}",
    judge: "{yes}",
  };
  throw fault("worker", `the ${kind} call returns ${expected[kind]}`, FAILED);
}

/** @param {unknown} text */
const textOf = (text) => (typeof text === "string" ? { text } : null);

// A question is held as JSON, whole and in its order. Its sentence alone is looked at.
/** @param {unknown} given @returns {{ question: Question } | null} */
function questionOf(given) {
  const question = JSON.parse(JSON.stringify(given));
  return isText(question?.question) ? { question } : null;
}

// The engine input that records a call that rejected, timed out or returned something unusable.
/** @param {WorkRequest} request @param {unknown} error @returns {EngineInput} */
export function failure(request, error) {
  const thrown = /** @type {{ code?: unknown, message?: unknown }} */ (error ?? {});
  const code = thrown.code === "timeout" || thrown.code === "uncertain" ? thrown.code : "worker";
  const next =
    code === "uncertain"
      ? `Find what effect ${request.effect} did outside the host, then start a new task.`
      : FAILED;
  const message = typeof thrown.message === "string" ? thrown.message : printed(error);
  return { type: "failed", data: { effect: request.effect, error: { code, message, next } } };
}

// A rejection may be any value, one that String() cannot convert included.
/** @param {unknown} value @returns {string} */
function printed(value) {
  try {
    return String(value);
  } catch {
    return `a rejection without a message (${Object.prototype.toString.call(value)})`;
  }
}

// Token usage as the function reported it; null means unknown, which differs from zero.
/** @param {unknown} usage @returns {{ input: number, output: number } | null} */
function usageOf(usage) {
  const { input, output } = /** @type {Record<string, unknown>} */ (usage ?? {});
  return typeof input === "number" && typeof output === "number" ? { input, output } : null;
}
