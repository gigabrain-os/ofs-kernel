// Drives one task to its end and then a second that continues it, and records the home feed.
// Dies at the crash point it is given: at an event, around a call, or after a command returned. The gates of each task are answered with the words it is
// given, in order, then with go. Remarks go in while a call runs, at every gate and after the end.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { open } from "../src/host/index.mjs";
import { durable, readLog } from "./durable.mjs";

const [home = "", dir = "", store = "", point = "{}", given = "{}"] = process.argv.slice(2);
/** @type {CrashPoint} */
const crash = JSON.parse(point);
/** @type {CrashRun} */
const { words, stage, again } = JSON.parse(given);
const ENDS = ["completed", "failed", "cancelled"];
// It leaves a mark, because on Windows an error of this program ends with the same exit code.
const die = () => {
  writeFileSync(`${store}-died`, "");
  process.kill(process.pid, "SIGKILL");
};
const feedLog = join(store, "feed.log");
const human = {};
let calls = readLog(join(store, "work.log")).length;

const api = await open({
  home,
  human,
  ...durable(store, (_input, stored) => {
    if (!stored) calls += 1;
    if (calls === crash.call && stored === (crash.stored ?? false)) die();
  }),
});

// Every command goes through here, so the child can die between any two it issues one after the
// other: after the nth has returned and before the next is sent.
let sent = 0;
/** @param {JsonObject} command @param {object} [authority] */
async function send(command, authority) {
  const snapshot = await api.send(command, authority);
  sent += 1;
  if (sent === crash.command) die();
  return snapshot;
}

// Every command has a key of its own, so a restart that sends it again changes nothing.
/** @param {string} id @param {string} key */
function remark(id, key) {
  return send({ kind: "annotate", key, id, type: "crash", data: { key } }, human);
}

// The word for a gate follows from its place among the gates the journal holds, so a restart
// gives the same gate the same answer.
/** @param {string} id @param {string} gate */
async function approve(id, gate) {
  let opened = 0;
  for await (const event of api.watch(id)) {
    if (event.type === "gate.opened") opened += 1;
    if (event.type === "gate.opened" && event.data.gate === gate) break;
  }
  await remark(id, `at-${gate}`);
  const text = words[opened - 1] ?? "go";
  return send({ kind: "answer", key: `go-${gate}`, id, gate, text }, human);
}

// Answer what an open task waits for: its gate, or the question its turn ended with. A stage that
// waits is left to its function.
/** @param {string} id @param {JsonObject} waits @param {string} [gate] */
async function reply(id, waits, gate) {
  if (gate !== undefined) return approve(id, gate);
  if (waits.for !== "question") return;
  const yes = { gate: waits.gate, text: "Yes", note: "Once." };
  await send({ kind: "answer", key: `yes-${waits.gate}`, id, ...yes }, human);
}

// Once the first task has ended: a remark on it, then the task that continues it.
/** @param {string} id */
async function follow(id) {
  await remark(id, "after");
  const more = again === null ? {} : { stage: again };
  const next = await send({
    kind: "start",
    key: "again",
    dir,
    request: "go on",
    from: id,
    ...more,
  });
  if (next.waits !== undefined) await reply(next.id, next.waits, next.gate?.id);
}

const seen = readLog(feedLog);
const feed = api.watch(null, seen.at(-1)?.pos ?? 0);
const entry = stage === null ? {} : { stage };
const task = await send({ kind: "start", key: "crash", dir, request: "survive", ...entry });
await remark(task.id, "early");
if (task.waits !== undefined) await reply(task.id, task.waits, task.gate?.id);
if (ENDS.includes(task.status)) await follow(task.id);
let logged = seen.length;
let done = seen.some((event) => event.id !== task.id && ENDS.includes(event.type ?? ""));
while (!done) {
  const { value: event } = await feed.next();
  if (event === undefined || !("pos" in event)) break;
  appendFileSync(feedLog, `${JSON.stringify(event)}\n`);
  logged += 1;
  if (logged === crash.event) die();
  if (event.type === "gate.opened") await approve(event.id, String(event.data.gate));
  if (event.type === "wait.began") await reply(event.id, event.data);
  if (ENDS.includes(event.type) && event.id === task.id) await follow(task.id);
  done = ENDS.includes(event.type) && event.id !== task.id;
}
await api.close();
