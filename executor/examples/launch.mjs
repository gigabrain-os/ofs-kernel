#!/usr/bin/env node
// An operator's launcher: it wires the trusted functions of one home and hands over to the client.
// Everything here runs with the operator's privileges. The factory supplies data only.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { Script } from "node:vm";
import { run } from "../src/cli/main.mjs";
import { open } from "../src/host/index.mjs";

// The home the client will use: --home, else $OFS_HOME, else a directory beside this file.
const { home: flagged } = parseArgs({ strict: false, options: { home: { type: "string" } } }).values;
// Resolved, because the workspace function below has to return absolute paths.
const home = resolve(
  typeof flagged === "string" ? flagged : (process.env.OFS_HOME ?? join(import.meta.dirname, ".home")),
);
process.env.OFS_HOME = home;

// Keeps each result under its effect ID, so a call repeated after a restart returns what it stored.
function once(work) {
  return async (input) => {
    const file = join(home, "adapter", `${encodeURIComponent(input.effect)}.json`);
    if (!existsSync(file)) {
      mkdirSync(join(home, "adapter"), { recursive: true });
      // Written beside the final name and renamed, so a crash leaves a whole result or none.
      writeFileSync(`${file}.part`, JSON.stringify(await work(input)));
      renameSync(`${file}.part`, file);
    }
    return JSON.parse(readFileSync(file, "utf8"));
  };
}

// A local stand-in for a model, with no sign-in: work passes on the owner's note, else the text it
// was handed, else the request; a judgment holds when the condition ends with the word last answered.
// When that text did not parse, it mends the one mistake it knows: a parenthesis left open before {.
const turn = once(({ kind, prompt, request, previous, added, answers }) => {
  const said = Object.values(answers);
  if (kind === "judge") return { yes: said.some(({ text }) => prompt.endsWith(` ${text}.`)) };
  const text = said.find(({ note }) => note !== null)?.note ?? previous ?? request;
  return { text: added?.startsWith("failed") ? text.replace(/(\([^()]*?)\s*\{/, "$1) {") : text };
});
turn.version = "passthrough-2";

// A genuine syntax check: V8 compiles the text as a script and never runs it. What it found is
// text, with the line first that the edges of the stage name.
const parses = once(({ text }) => {
  try {
    const compiled = new Script(text, { filename: "proposed.js" });
    return { text: compiled instanceof Script ? "passed" : "failed" };
  } catch (error) {
    return { text: `failed\n${error.name}: ${error.message}` };
  }
});
parses.version = "v8-script-2";

// The launcher owns working directories: it makes one for a task and removes it after the task ends.
const workspace = once(({ task }) => {
  const dir = join(home, "work", task);
  mkdirSync(dir, { recursive: true });
  return { dir };
});
workspace.version = "local-dir-1";

const wiring = { turn, after: { parses }, workspace };
await run(wiring);
await sweep();

// Settles once a turn of the event loop passes, by which time the committed events were replayed.
function caughtUp() {
  return new Promise((done) => {
    setImmediate(done, { done: true });
  });
}

// Reads the home feed from where the last sweep stopped, so an ending missed while down is still seen.
async function sweep() {
  const cursor = join(home, "sweep.pos");
  let pos = existsSync(cursor) ? Number(readFileSync(cursor, "utf8")) : 0;
  const api = await open({ ...wiring, home, human: {} });
  const feed = api.watch(null, pos);
  for (let item = await Promise.race([feed.next(), caughtUp()]); !item.done; item = await Promise.race([feed.next(), caughtUp()])) {
    const event = item.value;
    pos = event.pos;
    if (!["completed", "failed", "cancelled"].includes(event.type)) continue;
    const { dir } = await api.read(event.id);
    if (dir === undefined || !existsSync(dir)) continue;
    rmSync(dir, { recursive: true });
    console.error(`launcher: removed workspace ${dir}`);
  }
  await feed.return();
  await api.close();
  writeFileSync(cursor, String(pos));
}
