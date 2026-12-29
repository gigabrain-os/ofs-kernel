import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, wiring, start, until } from "../../../../executor/test/support.mjs";
if (isMainThread) {
  const root = await mkdtemp(join(tmpdir(), "probe-"));
  const home = join(root, "home");
  let release;
  const wired = wiring((x) => (x.kind === "work" ? new Promise((r) => (release = r)) : undefined));
  const api = await open({ ...wired, home, human: {} });
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  while (!release) await new Promise((r) => setTimeout(r, 5));
  const w = new Worker(new URL(import.meta.url), { workerData: home });
  console.log("thread:", await new Promise((r) => w.once("message", r)));
  await new Promise((r) => w.once("exit", r));
  const script = new URL("../../../../executor/test/second-writer.mjs", import.meta.url).pathname;
  console.log("other process ran effects:", spawnSync(process.execPath, ["--no-warnings", script, home, id], { encoding: "utf8" }).stdout);
  const peek = () => { const r = spawnSync(process.execPath, ["--no-warnings", "-e", `const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(${JSON.stringify(join(home, "journal.db"))},{readOnly:true});console.log(d.prepare("select seq,data from events where seq=5").all().map(r=>r.seq+" "+JSON.parse(r.data).text).join())`], { encoding: "utf8" }); return r.stdout.trim() || r.stderr.slice(0, 200); };
  console.log("event 5 after the other process:", peek());
  release({ text: "from the first host" });
  try { await until(api, id); console.log("first host:", JSON.stringify(await api.read(id))); }
  catch (e) { console.log("first host:", e.code, e.message); }
  await api.close();
  const db = new DatabaseSync(join(home, "journal.db"));
  console.log("event 5 after the first host:", JSON.parse(db.prepare("select data from events where seq=5").get().data).text);
  try { console.log(db.prepare("PRAGMA integrity_check").all()); console.log(db.prepare("select pos,seq,type from events order by pos").all().map((r) => `${r.pos}/${r.seq} ${r.type}`).join(", ")); }
  catch (e) { console.log("db:", e.message); }
} else {
  try { const a = await open({ ...wiring(), home: workerData, human: {} }); parentPort.postMessage("opened"); await a.close(); }
  catch (e) { parentPort.postMessage(e.code); }
}
