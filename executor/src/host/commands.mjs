import { fault } from "../engine/reduce.mjs";

const FIELDS = {
  start: {
    needs: ["dir", "request"],
    takes: ["stage", "from", "until", "unattended", "workspace", "by"],
  },
  answer: { needs: ["id", "gate"], takes: ["text", "note", "by"] },
  cancel: { needs: ["id"], takes: ["by"] },
  pause: { needs: ["id"], takes: ["by"] },
  resume: { needs: ["id"], takes: ["by"] },
  annotate: { needs: ["id", "type"], takes: ["data", "by"] },
};
const NEXT = "Send a command with the fields API 1 lists for its kind.";
const LARGEST = 65536;

// Check the shape of a command and give it one canonical form, which is its content for a repeated key.
/** @param {unknown} command @returns {Command} */
export function normalize(command) {
  const given = /** @type {Record<string, unknown>} */ (command ?? {});
  const kind = /** @type {keyof typeof FIELDS} */ (given.kind);
  if (typeof kind !== "string" || !Object.hasOwn(FIELDS, kind)) {
    throw invalid(`a command has one of the kinds ${Object.keys(FIELDS).join(", ")}`, "kind");
  }
  const named = ["key", ...FIELDS[kind].needs];
  requireFields(given, named, ["kind", ...named, ...FIELDS[kind].takes]);
  const { key, dir, request, id, gate, text, type } = /** @type {Record<string, string>} */ (given);
  const by = given.by ?? null;
  if (kind === "start") {
    const { stage = null, from = null, until = null } = given;
    const workspace = given.workspace === undefined ? null : objectOf("workspace", given.workspace);
    // JSON leaves unattended out when it is not given: a key used before the field keeps its content.
    const { unattended } = given;
    const start = { kind, key, dir, request, stage, from, until, workspace, by, unattended };
    return /** @type {StartCommand} */ (start);
  }
  if (kind === "annotate") {
    const data = objectOf("data", given.data);
    return /** @type {AnnotateCommand} */ ({ kind, key, id, type, data, by });
  }
  if (kind !== "answer") return /** @type {MarkCommand} */ ({ kind, key, id, by });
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
  for (const field of ["by", "stage", "from", "until"]) {
    if (given[field] !== undefined && (typeof given[field] !== "string" || given[field] === "")) {
      throw invalid(`${field} is a nonempty string`, field);
    }
  }
  if (given.unattended !== undefined && given.unattended !== true) {
    throw invalid("unattended is true or left out", "unattended");
  }
  if (given.note !== undefined && typeof given.note !== "string") {
    throw invalid("note is a string", "note");
  }
}

// The object a field gives, as the journal will hold it: a JSON object, {} when none was given.
/** @param {string} field @param {unknown} data @returns {JsonObject} */
function objectOf(field, data = {}) {
  try {
    const json = JSON.stringify(data);
    const plain = [null, Object.prototype].includes(Object.getPrototypeOf(data));
    if (plain && json[0] === "{" && Buffer.byteLength(json) <= LARGEST) return JSON.parse(json);
  } catch {
    // What JSON cannot hold is refused with the rest.
  }
  throw invalid(`${field} is a JSON object of at most ${LARGEST} bytes`, field);
}

/** @param {string} message @param {string} path @returns {Fault} */
function invalid(message, path) {
  return fault("invalid", message, NEXT, path);
}
