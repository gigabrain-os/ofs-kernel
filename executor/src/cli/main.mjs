#!/usr/bin/env node
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { open } from "../host/index.mjs";

const USAGE = `usage: ofs [--home DIR] [--json] COMMAND
  start FACTORY_DIR REQUEST [--key K] [--by WHO]   start a task and follow it to its next pause
    [--from TASK] [--stage NAME]                   continue an ended task, enter at a stage
    [--unattended]                                 nobody is there: no turn of it may ask
  read TASK                                        show the current snapshot
  watch TASK [--after SEQ]                         show the record, then follow to the next pause
  answer TASK [TEXT] [--gate ID] [--note TEXT] [--key K] [--by WHO]
  cancel TASK [--key K] [--by WHO]
  pause TASK [--key K] [--by WHO]                  stop its call and hold it, also over a restart
  resume TASK [--key K] [--by WHO]                 let it go on and follow it to its next pause
  feed [--after POS] [--follow]                    events of every task in the home
The home is --home, else $OFS_HOME, else ~/.ofs. One process at a time writes a home.`;
const UNEXPECTED =
  "The client failed for the reason above. Read the task before repeating a command.";
const OPTIONS = /** @type {const} */ ({
  home: { type: "string" },
  json: { type: "boolean" },
  key: { type: "string" },
  by: { type: "string" },
  gate: { type: "string" },
  note: { type: "string" },
  after: { type: "string" },
  from: { type: "string" },
  stage: { type: "string" },
  unattended: { type: "boolean" },
  follow: { type: "boolean" },
});
// The fields of an event that a line of the record shows, in this order.
const SHOWN =
  "stage scope visit kind worker wait name to for who says text question yes prompt outputs output added request unattended note dir by";
const OBSERVER = "this terminal has no trusted functions";
const FINAL = new Set(["completed", "failed", "cancelled"]);
/** @type {Record<string, (context: CliContext) => Promise<void>>} */
const COMMANDS = { start, read, watch, answer, cancel: mark, pause: mark, resume: mark, feed };

// Run one command against a home. A launcher calls this with the operator's trusted functions, or
// with a kernel it has opened and closes itself.
/** @param {Wiring | Lent} [wiring] @param {string[]} [argv] @returns {Promise<void>} */
export async function run(wiring, argv = process.argv.slice(2)) {
  const json = argv.includes("--json");
  /** @type {Api | undefined} */
  let own;
  try {
    const { flags, positionals } = parse(argv);
    const [name = "", ...args] = positionals;
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (command === undefined) throw usage(name === "" ? "name a command" : `no command ${name}`);
    const lent = lentBy(wiring, flags);
    const human = lent?.human ?? {};
    const api =
      lent?.kernel ?? (own = await openHome(/** @type {Wiring} */ (wiring), flags, human));
    await command({ api, human, name, flags, args, wired: wiring !== undefined });
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write(`${describeError(error, json)}\n`);
  } finally {
    await own?.close();
  }
}

/** @param {Wiring | Lent | undefined} wiring @param {CliFlags} flags @returns {Lent | undefined} */
function lentBy(wiring, flags) {
  if (wiring === undefined || !("kernel" in wiring)) return undefined;
  if (flags.home !== undefined) throw usage("the launcher has chosen the home");
  return wiring;
}

/** @param {Wiring | undefined} wiring @param {CliFlags} flags @param {object} human */
function openHome(wiring, flags, human) {
  const home = flags.home ?? process.env.OFS_HOME ?? join(homedir(), ".ofs");
  return open({ ...(wiring ?? { turn: observe }), home, human });
}

/** @param {CliContext} context */
async function start({ api, flags, args, wired }) {
  const [dir, ...words] = args;
  if (dir === undefined || words.length === 0)
    throw usage("start takes a factory directory and a request");
  if (!wired) {
    const next =
      "Run start through the operator's launcher, which wires turn, workspace and the steps beside it.";
    throw Object.assign(new Error(OBSERVER), { code: "unbound", next });
  }
  const { by, from, stage, unattended } = flags;
  const command = { kind: "start", key: keyOf(flags, "start"), dir: resolve(dir), by, from, stage };
  const { id } = await api.send({ ...command, unattended, request: words.join(" ") });
  print(flags, await follow(api, id, 0, flags));
}

/** @param {CliContext} context */
async function read({ api, flags, args }) {
  print(flags, await api.read(taskOf(args)));
}

/** @param {CliContext} context */
async function watch({ api, flags, args }) {
  print(flags, await follow(api, taskOf(args), Number(flags.after ?? 0), flags));
}

/** @param {CliContext} context */
async function answer({ api, human, flags, args }) {
  const id = taskOf(args);
  const before = await api.read(id);
  const repeatable = flags.key !== undefined && flags.gate === undefined;
  const answered = repeatable ? await answeredGates(api, id, before.seq) : [];
  const waiting = flags.gate ?? before.gate?.id ?? before.waits?.gate;
  const gates = [waiting, ...answered].filter((gate) => gate !== undefined);
  if (gates.length === 0) {
    const next = `Follow the task with: ofs watch ${id}`;
    throw Object.assign(new Error(`task ${id} waits for no answer`), { code: "conflict", next });
  }
  if (args[1] === undefined && before.waits !== undefined) print(flags, before);
  const question = `${before.waits?.says ?? "answer"} [${before.gate?.outputs ?? "as shown above"}] `;
  const text = args[1] ?? (await ask(plain(question)));
  const { note, by } = flags;
  const command = { kind: "answer", key: keyOf(flags, "answer"), id, text, note, by };
  await sendToOne(api, human, gates, command);
  print(flags, await follow(api, id, before.seq, flags));
}

// Send the answer to the first of these gates whose command the key does not contradict: a key
// that already carries a command belongs to an earlier answer, which is repeated at its own gate.
/** @param {Api} api @param {object} human @param {unknown[]} gates @param {object} command */
async function sendToOne(api, human, gates, command) {
  for (const [index, gate] of gates.entries()) {
    try {
      return await api.send({ ...command, gate }, human);
    } catch (error) {
      const used = error instanceof Error && "path" in error && error.path === "key";
      if (!used || index === gates.length - 1) throw error;
    }
  }
}

// The gates answered so far, latest first: with --key and without --gate, a retry is the same
// command as the answer one of them took.
/** @param {Api} api @param {string} id @param {number} seq @returns {Promise<unknown[]>} */
async function answeredGates(api, id, seq) {
  const gates = [];
  for await (const item of api.watch(id)) {
    if (["gate.answered", "wait.answered"].includes(item.type)) gates.unshift(item.data.gate);
    if ("seq" in item && item.seq >= seq) break;
  }
  return gates;
}

/** @param {CliContext} context */
async function mark({ api, human, name, flags, args }) {
  const id = taskOf(args);
  const seq = name === "resume" ? (await api.read(id)).seq : 0;
  const sent = await api.send({ kind: name, key: keyOf(flags, name), id, by: flags.by }, human);
  print(flags, name === "resume" ? await follow(api, id, seq, flags) : sent);
}

/** @param {CliContext} context */
async function feed({ api, flags }) {
  const events = api.watch(null, Number(flags.after ?? 0));
  try {
    for (;;) {
      const item = await (flags.follow ? events.next() : Promise.race([events.next(), idle()]));
      if (item.done) break;
      process.stdout.write(`${describeItem(item.value, flags, true)}\n`);
    }
  } finally {
    await events.return?.();
  }
}

// The record ends where a turn of the event loop passes with nothing more to replay.
/** @returns {Promise<FeedResult>} */
function idle() {
  return new Promise((done) => {
    setImmediate(done, { done: true, value: undefined });
  });
}

// Print what happens to a task after `after` until it waits at a gate or for the answer to a
// question, is paused or held, or ends. While a call waits it goes on: that call runs here.
/** @param {Api} api @param {string} id @param {number} after @param {CliFlags} flags @returns {Promise<Snapshot>} */
async function follow(api, id, after, flags) {
  /** @param {number} seen */
  const settled = async (seen) => {
    const snapshot = await api.read(id);
    const { status, error, paused, gate, waits } = snapshot;
    const calls = status === "running" || (status === "waiting" && !gate && !waits?.question);
    const still = !calls || error !== undefined || paused;
    return still && snapshot.seq <= seen ? snapshot : null;
  };
  let snapshot = await settled(after);
  if (snapshot !== null) return snapshot;
  for await (const item of api.watch(id, after)) {
    process.stdout.write(`${describeItem(item, flags, false)}\n`);
    if ("seq" in item) snapshot = await settled(item.seq);
    if (snapshot !== null) break;
  }
  return snapshot ?? api.read(id);
}

/** @param {CliFlags} flags @param {Snapshot} snapshot */
function print(flags, snapshot) {
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(snapshot)}\n`);
    return;
  }
  const { id, status, stage, gate, waits, output, added, error, dir, paused } = snapshot;
  const lines = [`task ${id} is ${status}${stage === undefined ? "" : ` at ${stage}`}`];
  if (dir !== undefined) lines.push(`workspace ${dir}`);
  if (gate === undefined && waits !== undefined) lines.push(...describeWait(id, waits));
  if (gate !== undefined) {
    lines.push(`gate ${gate.name}: ${gate.prompt}`, `answer with one of: ${gate.outputs}`);
    lines.push(`  ofs answer ${id} WORD --gate ${gate.id}`);
  }
  if (paused) lines.push("paused, resume it with:", `  ofs resume ${id}`);
  if (output !== undefined) lines.push(`output: ${output}`);
  if (added !== undefined) lines.push(`added: ${added}`);
  if (error !== undefined) {
    const held = FINAL.has(status) ? "" : "held, ";
    lines.push(`${held}${error.code}: ${error.message}`, `next: ${error.next}`);
  }
  process.stdout.write(`${plain(lines.join("\n"))}\n`);
}

/** @param {unknown} value @returns {string} What a question holds beside its sentence is any JSON. */
const shown = (value) => (typeof value === "string" ? value : JSON.stringify(value));

// What a task waits for, on whom and since when, and how a person answers where one can.
/** @param {string} id @param {NonNullable<Snapshot["waits"]>} waits @returns {string[]} */
function describeWait(id, { for: what, who, since, says, gate, question, ways }) {
  const lines = [`waits for ${what}${who === null ? "" : ` on ${who}`} since ${since}`];
  if (says !== "") lines.push(says);
  if (question?.comment !== undefined) lines.push(shown(question.comment));
  for (const [index, choice] of [question?.choices ?? []].flat().entries())
    lines.push(`  - ${shown(choice)}${index === 0 ? " (recommended)" : ""}`);
  if (question !== undefined) lines.push("answer in your own words or with a choice:");
  if (ways !== undefined)
    lines.push(
      "answer in its place, which nothing has confirmed, with one of these; --note TEXT adds lines below it, such as an address:",
    );
  for (const way of ways ?? [])
    lines.push(`  ${way.answer}: goes to ${way.to}${way.when === null ? "" : `, ${way.when}`}`);
  if (gate !== undefined) lines.push(`  ofs answer ${id} TEXT --gate ${gate}`);
  return lines;
}

/** @param {FeedItem} item @param {CliFlags} flags @param {boolean} home @returns {string} */
function describeItem(item, flags, home) {
  if (flags.json) return JSON.stringify(item);
  const where = "seq" in item ? String(home ? item.pos : item.seq).padStart(4) : "   ~";
  const fields = SHOWN.split(" ")
    .filter((field) => item.data[field] !== undefined && item.data[field] !== null)
    .map((field) => `${field}=${JSON.stringify(item.data[field])}`);
  const error = /** @type {FaultData | undefined} */ (item.data.error);
  if (item.type === "progress") fields.push(JSON.stringify(item.data));
  else if (error !== undefined) fields.push(`${error.code}: ${error.message}`);
  return plain(
    [where, home ? item.id : "", item.type.padEnd(13), ...fields].filter(Boolean).join(" "),
  );
}

// Text from factories, models and steps is data. Line breaks and tabs print as they are; every
// other control character, a lone carriage return included, prints as a visible code.
/** @param {string} text @returns {string} */
function plain(text) {
  return text.replaceAll("\r\n", "\n").replace(/[^\P{Cc}\n\t]/gu, (char) => {
    return `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`;
  });
}

// A fault prints as it is. Any other error is unexpected and is reported as such, with its cause.
/** @param {unknown} error @param {boolean} json @returns {string} */
function describeError(error, json) {
  const fault = /** @type {Partial<Fault>} */ (
    error instanceof Error ? error : new Error(String(error))
  );
  const { message, next = UNEXPECTED, path } = fault;
  const code = typeof fault.next === "string" ? fault.code : "uncertain";
  if (json) return JSON.stringify({ code, message, next, path });
  const at = path === undefined ? "" : ` (${path})`;
  return plain(`${code}: ${message}${at}\nnext: ${next}`);
}

/** @param {string[]} argv @returns {{ flags: CliFlags, positionals: string[] }} */
function parse(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
    });
    return { flags: values, positionals };
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error));
  }
}

/** Stands in for turn in a terminal that only inspects, answers and cancels: every task stays held. */
async function observe() {
  throw new Error(OBSERVER);
}
observe.version = "observer";

/** @param {string} message @returns {Error} */
function usage(message) {
  return Object.assign(new Error(message), { code: "invalid", next: USAGE });
}

/** @param {string[]} args @returns {string} */
function taskOf(args) {
  if (args[0] === undefined) throw usage("name a task");
  return args[0];
}

// A key that makes this invocation one command; pass --key to make a retry idempotent.
/** @param {CliFlags} flags @param {string} kind @returns {string} */
function keyOf(flags, kind) {
  return flags.key ?? `${kind}-${crypto.randomUUID()}`;
}

/** @param {string} question @returns {Promise<string>} */
async function ask(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await terminal.question(question)).trim();
  } finally {
    terminal.close();
  }
}

if (import.meta.main) await run();
