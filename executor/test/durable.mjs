import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Trusted functions that keep each result under its effect ID, as API 1 asks of an adapter:
 * called again with the same effect they return the stored result and do the work once.
 */
/** @param {string} store @param {(input: JsonObject, stored: boolean) => void} [observe] @returns {Wiring} */
export function durable(store, observe) {
  mkdirSync(store, { recursive: true });
  /** @param {(input: TrustedInput) => unknown} work @returns {TrustedFunction} */
  const once = (work) => {
    /** @param {JsonObject} input */
    const fn = async (input) => {
      const file = join(store, `${encodeURIComponent(String(input.effect))}.json`);
      appendFileSync(join(store, "calls.log"), `${JSON.stringify(input)}\n`);
      observe?.(input, false);
      if (!existsSync(file)) {
        appendFileSync(join(store, "work.log"), `${String(input.effect)}\n`);
        writeFileSync(file, JSON.stringify(work(/** @type {TrustedInput} */ (input))));
      }
      observe?.(input, true);
      return JSON.parse(readFileSync(file, "utf8"));
    };
    return Object.assign(fn, { version: "1" });
  };
  const turn = once((x) => {
    if (x.kind === "work") return { text: `${x.stage} ${x.visit}` };
    const said = Object.values(x.answers).map((answer) => answer.text);
    return { yes: said.length === 0 || said.some((word) => x.prompt.endsWith(` ${word}.`)) };
  });
  return {
    turn: Object.assign(turn, { folders: true }),
    after: { sound: once((x) => ({ text: `sound ${x.visit}` })) },
    before: { notes: once((x) => ({ text: `notes ${x.visit}` })) },
    workspace: once(() => ({ dir: join(store, "space") })),
  };
}

// The lines of a log: events of the feed, inputs of the calls, or effect IDs as plain text.
/** @param {string} file @returns {(Partial<TaskEvent> & JsonObject)[]} */
export function readLog(file) {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.map((line) => (line.startsWith("{") ? JSON.parse(line) : line));
}
