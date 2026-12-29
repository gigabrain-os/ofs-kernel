// Drives one task to its end and records the home feed. Dies at the crash point it is given.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { open } from "../src/host/index.mjs";
import { durable, readLog } from "./durable.mjs";

const [home = "", dir = "", store = "", point = "{}"] = process.argv.slice(2);
/** @type {CrashPoint} */
const crash = JSON.parse(point);
const die = () => process.kill(process.pid, "SIGKILL");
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

/** @param {string} id @param {string} gate */
const approve = (id, gate) =>
  api.send({ kind: "answer", key: `go-${gate}`, id, gate, text: "go" }, human);

const seen = readLog(feedLog);
const feed = api.watch(null, seen.at(-1)?.pos ?? 0);
const task = await api.send({ kind: "start", key: "crash", dir, request: "survive" });
if (task.gate !== undefined) await approve(task.id, task.gate.id);
let last = seen.at(-1)?.type;
while (!["completed", "failed", "cancelled"].includes(last ?? "")) {
  const { value: event } = await feed.next();
  if (event === undefined || !("pos" in event)) break;
  appendFileSync(feedLog, `${JSON.stringify(event)}\n`);
  if (event.seq === crash.seq) die();
  if (event.type === "gate.opened") await approve(event.id, String(event.data.gate));
  last = event.type;
}
await api.close();
