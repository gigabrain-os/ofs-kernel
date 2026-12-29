// One writer per home: every kind of open is refused while a host holds the home, and a refused
// open leaves the holder's lock as it was, which the other process at the end of each test shows.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { cp, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, until, waitFor, wiring } from "./support.mjs";

const ROOT = join(import.meta.dirname, "..");
const HOST = pathToFileURL(join(ROOT, "src/host/index.mjs")).href;
const SECOND_WRITER = join(import.meta.dirname, "second-writer.mjs");
const OPEN_IN_THREAD = `
  const { parentPort, workerData } = require("node:worker_threads");
  import(workerData.host).then(async ({ open }) => {
    const turn = Object.assign(async () => ({ text: "" }), { version: "1" });
    try {
      await open({ home: workerData.home, turn, checks: {}, human: {} });
      parentPort.postMessage("opened");
    } catch (error) {
      parentPort.postMessage(error.code);
    }
  });`;

// What another process reports when it opens this home: a refusal code, or the effects it ran.
/** @param {string} home @param {string} [id] @returns {unknown} */
function otherProcess(home, id) {
  const args = ["--no-warnings", SECOND_WRITER, home, ...(id === undefined ? [] : [id])];
  return JSON.parse(spawnSync(process.execPath, args, { encoding: "utf8" }).stdout);
}

// A host that holds a home with one call open, which any second writer would run again.
/** @param {import("node:test").TestContext} t */
async function holder(t) {
  const root = await scratch(t);
  const home = join(root, "home");
  const wired = wiring(() => new Promise(() => {}));
  const api = await open({ ...wired, home, human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await waitFor(() => wired.calls.length === 1);
  return { root, home, id, api };
}

/** @param {{ home: string, id: string, api: Api }} held */
async function assertStillHeld({ home, id, api }) {
  const ran = otherProcess(home, id);
  assert.equal(ran, "conflict", `another process became a writer and ran ${JSON.stringify(ran)}`);
  assert.equal((await api.read(id)).status, "running", "the holder still serves its task");
}

await test("the first open takes the home and a later one takes it after close", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const files = (await readdir(home)).filter((name) => !name.endsWith("-journal"));
  assert.deepEqual(files, ["journal.db"]);
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  await first.close();
  assert.deepEqual(otherProcess(home), [], "another process opens a home nobody holds");
  const second = await open({ ...wiring(), home, human: {} });
  assert.equal((await second.read(id)).status, "waiting");
  await second.close();
});

await test("an open from another process is refused", async (t) => {
  await assertStillHeld(await holder(t));
});

await test("a second open in the same module is refused", async (t) => {
  const held = await holder(t);
  await assert.rejects(open({ ...wiring(), home: held.home, human: {} }), refusal("conflict"));
  await assertStillHeld(held);
});

await test("an open through a second copy of the package is refused", async (t) => {
  const held = await holder(t);
  const copy = join(held.root, "copy");
  await cp(join(ROOT, "src"), join(copy, "src"), { recursive: true });
  await cp(join(ROOT, "schemas"), join(copy, "schemas"), { recursive: true });
  await symlink(join(ROOT, "node_modules"), join(copy, "node_modules"));
  /** @type {{ open: (options: unknown) => Promise<Api> }} */
  const second = await import(pathToFileURL(join(copy, "src/host/index.mjs")).href);
  assert.notEqual(second.open, open);
  await assert.rejects(
    second.open({ ...wiring(), home: held.home, human: {} }),
    refusal("conflict"),
  );
  await assertStillHeld(held);
});

await test("an open from a worker thread is refused", async (t) => {
  const held = await holder(t);
  const workerData = { home: held.home, host: HOST };
  const thread = new Worker(OPEN_IN_THREAD, { eval: true, workerData });
  assert.equal(await new Promise((resolve) => thread.once("message", resolve)), "conflict");
  await thread.terminate();
  await assertStillHeld(held);
});

await test("a refused open of a home under another name for it is refused the same", async (t) => {
  const held = await holder(t);
  const alias = join(held.root, "alias");
  await symlink(held.home, alias);
  await assert.rejects(open({ ...wiring(), home: alias, human: {} }), refusal("conflict"));
  await assertStillHeld(held);
});
