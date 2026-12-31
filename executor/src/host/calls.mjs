import { isAbsolute } from "node:path";
import { fault } from "../engine/reduce.mjs";

const FAILED = "Start a new task once the cause is fixed; a failed task is final.";

// Run one trusted function under the stall and wall clocks. Rejects with timeout when a clock runs
// out. An aborted call has no clock and reports nothing, and settles when the function does.
/** @param {TrustedFunction} fn @param {JsonObject} input @param {CallOptions} options @returns {Promise<unknown>} */
export function call(fn, input, { abort, limits, report }) {
  return new Promise((resolve, reject) => {
    let open = true;
    /** @param {string} clock @param {number} limit */
    const expire = (clock, limit) => {
      close();
      reject(fault("timeout", `the call passed its ${clock} limit of ${limit} ms`, FAILED));
      abort.abort();
    };
    let stall = setTimeout(expire, limits.stall, "stall", limits.stall);
    const wall =
      limits.wall === undefined ? undefined : setTimeout(expire, limits.wall, "wall", limits.wall);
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
      clearTimeout(stall);
      stall = setTimeout(expire, limits.stall, "stall", limits.stall);
      report(data);
    };
    abort.signal.addEventListener("abort", close);
    // The function is called at once, so nothing can pause or end the task before it runs.
    new Promise((done) => done(fn(input, abort.signal, progress)))
      .finally(close)
      .then(resolve, reject);
  });
}

// The engine input that records what a trusted function returned; throws when the return is unusable.
/** @param {WorkRequest} request @param {unknown} returned @returns {EngineInput} */
export function outcome(request, returned) {
  const { effect, kind } = request;
  const result = /** @type {Record<string, unknown>} */ (returned ?? {});
  if (kind === "workspace" && typeof result.dir === "string" && isAbsolute(result.dir)) {
    return { type: "prepared", data: { effect, dir: result.dir } };
  }
  if (kind === "work" && typeof result.text === "string") {
    const data = { effect, text: result.text, usage: usageOf(result.usage) };
    return { type: "returned", data };
  }
  if (kind === "before" && typeof result.text === "string") {
    return { type: "returned", data: { effect, text: result.text } };
  }
  if (kind === "judge" && typeof result.yes === "boolean") {
    return { type: "returned", data: { effect, yes: result.yes } };
  }
  if (kind === "check" && typeof result.ok === "boolean") {
    const reason = typeof result.reason === "string" ? { reason: result.reason } : {};
    return { type: "returned", data: { effect, ok: result.ok, ...reason } };
  }
  const expected = {
    workspace: "{dir} with an absolute path",
    before: "{text}",
    work: "{text}",
    judge: "{yes}",
    check: "{ok}",
  };
  throw fault("worker", `a ${kind} call returns ${expected[kind]}`, FAILED);
}

// The engine input that records a call that rejected, timed out or returned something unusable.
/** @param {WorkRequest} request @param {unknown} error @returns {EngineInput} */
export function failure(request, error) {
  const thrown = /** @type {{ code?: unknown, message?: unknown }} */ (error ?? {});
  const kept = thrown.code === "timeout" || thrown.code === "uncertain" ? thrown.code : null;
  const code = kept ?? (request.kind === "check" ? "check" : "worker");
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
