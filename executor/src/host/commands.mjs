import { fault } from "../engine/reduce.mjs";

const REQUIRED = {
  start: ["dir", "request"],
  answer: ["id", "gate"],
  cancel: ["id"],
  annotate: ["id", "type"],
};
const NEXT = "Send start, answer, cancel or annotate with the fields API 1 lists.";
const OPTIONAL = {
  start: ["stage", "from", "by"],
  answer: ["text", "note", "by"],
  cancel: ["by"],
  annotate: ["data", "by"],
};
const REMARK = 65536;

// Check the shape of a command and give it one canonical form, which is its content for a repeated key.
/** @param {unknown} command @returns {Command} */
export function normalize(command) {
  const given = /** @type {Record<string, unknown>} */ (command ?? {});
  const kind = /** @type {keyof typeof REQUIRED} */ (given.kind);
  if (typeof given !== "object" || typeof kind !== "string" || !Object.hasOwn(REQUIRED, kind)) {
    throw invalid("a command has kind start, answer, cancel or annotate", "kind");
  }
  const named = ["key", ...REQUIRED[kind]];
  requireFields(given, named, ["kind", ...named, ...OPTIONAL[kind]]);
  const { key, dir, request, id, gate, text, type } = /** @type {Record<string, string>} */ (given);
  const by = given.by ?? null;
  if (kind === "start") {
    const { stage = null, from = null } = given;
    return /** @type {StartCommand} */ ({ kind, key, dir, request, stage, from, by });
  }
  if (kind === "cancel") return /** @type {CancelCommand} */ ({ kind, key, id, by });
  if (kind === "annotate") {
    return /** @type {AnnotateCommand} */ ({ kind, key, id, type, data: remark(given.data), by });
  }
  return /** @type {AnswerCommand} */ ({ kind, key, id, gate, text, note: given.note ?? null, by });
}

/** @param {Record<string, unknown>} given @param {string[]} named @param {string[]} known */
function requireFields(given, named, known) {
  const extra = Object.keys(given).find((field) => !known.includes(field));
  if (extra !== undefined) throw invalid(`this command has no field ${extra}`, extra);
  // The request is free text; every other named field identifies something.
  const blank = named.find((field) => {
    return typeof given[field] !== "string" || (given[field] === "" && field !== "request");
  });
  if (blank !== undefined) throw invalid(`${blank} is a nonempty string`, blank);
  for (const field of ["by", "stage", "from"]) {
    if (given[field] !== undefined && (typeof given[field] !== "string" || given[field] === "")) {
      throw invalid(`${field} is a nonempty string`, field);
    }
  }
  if (given.note !== undefined && typeof given.note !== "string") {
    throw invalid("note is a string", "note");
  }
}

// The data of a remark as the journal will hold it: a JSON object, {} when none was given.
/** @param {unknown} data @returns {JsonObject} */
function remark(data = {}) {
  try {
    const json = JSON.stringify(data);
    const held = JSON.parse(json);
    const object = typeof held === "object" && held !== null && !Array.isArray(held);
    if (object && Buffer.byteLength(json) <= REMARK) return held;
  } catch {
    // What JSON cannot hold is refused with the rest.
  }
  throw invalid(`data is a JSON object of at most ${REMARK} bytes`, "data");
}

/** @param {string} message @param {string} path @returns {Fault} */
function invalid(message, path) {
  return fault("invalid", message, NEXT, path);
}
