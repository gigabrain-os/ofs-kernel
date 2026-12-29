import { fault } from "../engine/reduce.mjs";

const REQUIRED = { start: ["dir", "request"], answer: ["id", "gate"], cancel: ["id"] };
const OPTIONAL = { start: ["by"], answer: ["text", "note", "by"], cancel: ["by"] };

// Check the shape of a command and give it one canonical form, which is its content for a repeated key.
/** @param {unknown} command @returns {Command} */
export function normalize(command) {
  const given = /** @type {Record<string, unknown>} */ (command ?? {});
  const kind = /** @type {keyof typeof REQUIRED} */ (given.kind);
  if (typeof given !== "object" || typeof kind !== "string" || !Object.hasOwn(REQUIRED, kind)) {
    throw invalid("a command has kind start, answer or cancel", "kind");
  }
  const named = ["key", ...REQUIRED[kind]];
  requireFields(given, named, ["kind", ...named, ...OPTIONAL[kind]]);
  const { key, dir, request, id, gate, text } = /** @type {Record<string, string>} */ (given);
  const by = given.by ?? null;
  if (kind === "start") return /** @type {StartCommand} */ ({ kind, key, dir, request, by });
  if (kind === "cancel") return /** @type {CancelCommand} */ ({ kind, key, id, by });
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
  if (given.by !== undefined && (typeof given.by !== "string" || given.by === "")) {
    throw invalid("by is a nonempty string that names the sender", "by");
  }
  if (given.note !== undefined && typeof given.note !== "string") {
    throw invalid("note is a string", "note");
  }
}

/** @param {string} message @param {string} path @returns {Fault} */
function invalid(message, path) {
  return fault(
    "invalid",
    message,
    "Send start, answer or cancel with the fields API 1 lists.",
    path,
  );
}
