// DUR-3: a refused open() in a worker thread of the owning process releases the writer lock.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, wiring } from "../../../../executor/test/support.mjs";

const HOST = new URL("../../../../executor/src/host/index.mjs", import.meta.url).href;
const SECOND = fileURLToPath(new URL("../../../../executor/test/second-writer.mjs", import.meta.url));
const OPEN_IN_THREAD = `
  const { parentPort, workerData } = require("node:worker_threads");
  import(workerData.host).then(async ({ open }) => {
    const turn = Object.assign(async () => ({ text: "" }), { version: "1" });
    try { await open({ home: workerData.home, turn, checks: {}, human: {} }); parentPort.postMessage("opened"); }
    catch (error) { parentPort.postMessage(error.code); }
  });`;

await test("another process stays refused after a worker thread was refused the home", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const wired = wiring(() => new Promise(() => {}));
  const api = await open({ ...wired, home, human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  while (wired.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const thread = new Worker(OPEN_IN_THREAD, { eval: true, workerData: { home, host: HOST } });
  assert.equal(await new Promise((resolve) => thread.once("message", resolve)), "conflict");
  await thread.terminate();
  const run = spawnSync(process.execPath, ["--no-warnings", SECOND, home, id], { encoding: "utf8" });
  const seen = JSON.parse(run.stdout);
  assert.equal(seen, "conflict", `a second process became a writer and ran effects ${JSON.stringify(seen)}`);
});
