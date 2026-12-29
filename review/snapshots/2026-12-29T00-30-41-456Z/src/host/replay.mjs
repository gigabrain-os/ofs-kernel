import { fault, reduce } from "../engine/reduce.mjs";

const CODES = new Set(
  "invalid unsupported unbound forbidden conflict missing answer limit timeout uncertain check worker".split(
    " ",
  ),
);

// Take one journal event of a task. An event the reducer did not announce is the next recorded
// input and is reduced; every event has to carry the type the reducer expects at that place.
/** @param {Plan} plan @param {Replay} replay @param {TaskEvent} event @returns {Replay & { record: EngineRecord }} */
export function replayEvent(plan, replay, event) {
  let { state, expected } = replay;
  if (expected.length === 0) {
    ({ state, records: expected } = reduce(plan, state, inputOf(event)));
  }
  const [record, ...rest] = expected;
  if (record === undefined || record.type !== event.type) throw unreadable(event);
  return { state, expected: rest, seq: event.seq, record };
}

// The reducer input an event recorded, checked field by field: a journal is read back from disk.
/** @param {TaskEvent} event @returns {EngineInput} */
function inputOf(event) {
  const { id, type, data } = event;
  const { factory, request, gate, effect, error } = data;
  const by = typeof data.by === "string" ? data.by : null;
  if (type === "started" && typeof factory === "string" && typeof request === "string") {
    return { type, id, data: { ...data, factory, request, by } };
  }
  if (type === "cancelled") return { type, data: { ...data, by } };
  if (type === "gate.answered" && typeof gate === "string") {
    const note = typeof data.note === "string" ? data.note : null;
    return { type, data: { ...data, gate, text: data.text, note, by } };
  }
  if (type === "failed" && typeof effect === "string" && isFaultData(error)) {
    return { type, data: { ...data, effect, error } };
  }
  if ((type === "prepared" || type === "returned") && typeof effect === "string") {
    return { type, data: outcomeOf(data, effect) };
  }
  throw unreadable(event);
}

/** @param {JsonObject} data @param {string} effect @returns {CallOutcome} */
function outcomeOf(data, effect) {
  const { dir, text, yes, ok, reason, ...measured } = data;
  /** @type {CallOutcome} */
  const outcome = { ...measured, effect };
  if (typeof dir === "string") outcome.dir = dir;
  if (typeof text === "string") outcome.text = text;
  if (typeof yes === "boolean") outcome.yes = yes;
  if (typeof ok === "boolean") outcome.ok = ok;
  if (typeof reason === "string") outcome.reason = reason;
  return outcome;
}

/** @param {unknown} value @returns {value is FaultData} */
function isFaultData(value) {
  if (typeof value !== "object" || value === null) return false;
  const { code, message, next } = /** @type {Record<string, unknown>} */ (value);
  const known = typeof code === "string" && CODES.has(code);
  return known && typeof message === "string" && typeof next === "string";
}

/** @param {TaskEvent} event @returns {Fault} */
function unreadable(event) {
  const next = "Restore the journal from a copy; its events and its pinned plan disagree.";
  return fault("unsupported", `event ${event.seq} of task ${event.id} does not replay`, next);
}
