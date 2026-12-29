import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { durable, readLog } from "./durable.mjs";
import { FACTORIES, factory, scratch } from "./support.mjs";

const CHILD = join(import.meta.dirname, "crash-child.mjs");

/** @param {string} root @param {string} dir @param {CrashPoint} point @returns {Promise<string | number | null>} */
function runChild(root, dir, point) {
  const args = [CHILD, join(root, "home"), dir, join(root, "store"), JSON.stringify(point)];
  const child = spawn(process.execPath, ["--no-warnings", ...args], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  return new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal ?? code)));
}

// What the journal, the feed consumer and the functions saw, with the names of this run taken out.
/** @param {string} root */
async function observe(root) {
  const store = join(root, "store");
  const api = await open({ ...durable(store), home: join(root, "home"), human: {} });
  const feed = readLog(join(store, "feed.log"));
  const id = feed[0]?.id ?? "";
  const events = [];
  for await (const event of api.watch(id)) events.push(event);
  await api.close();
  /** @param {unknown} value */
  const neutral = (value) => {
    const text = JSON.stringify(value).replaceAll(id, "TASK").replaceAll(store, "STORE");
    return JSON.parse(text.replaceAll(/"(at|elapsed)":("[^"]*"|\d+),?/g, "").replaceAll(",}", "}"));
  };
  const calls = readLog(join(store, "calls.log"));
  return {
    events: neutral(events),
    feed: neutral(feed),
    calls: neutral(calls),
    work: neutral(readLog(join(store, "work.log"))),
  };
}

/** @param {import("node:test").TestContext} t @param {string} dir @param {CrashPoint} [point] */
async function survive(t, dir, point) {
  const root = await scratch(t);
  if (point !== undefined)
    assert.equal(await runChild(root, dir, point), "SIGKILL", JSON.stringify(point));
  assert.equal(await runChild(root, dir, {}), 0, `restart after ${JSON.stringify(point)}`);
  return observe(root);
}

await test("a crash at any commit or dispatch boundary loses nothing and repeats no work", async (t) => {
  const dir = await factory(await scratch(t), FACTORIES.checked);
  const whole = await survive(t, dir);
  assert.equal(whole.events.at(-1).type, "completed");
  assert.deepEqual(whole.feed, whole.events, "the feed consumer saw the journal");
  assert.equal(
    whole.work.length,
    whole.calls.length,
    "an uninterrupted run calls each function once",
  );

  /** @type {CrashPoint[]} */
  const points = [
    ...whole.events.map((/** @type {TaskEvent} */ event) => ({ seq: event.seq })),
    ...whole.work.flatMap((/** @type {string} */ _effect, /** @type {number} */ index) => [
      { call: index + 1, stored: false },
      { call: index + 1, stored: true },
    ]),
  ];
  t.diagnostic(
    `${points.length} crash points over ${whole.events.length} events and ${whole.work.length} calls`,
  );
  const runs = await Promise.all(points.map((point) => survive(t, dir, point)));
  runs.forEach((run, index) => {
    const at = JSON.stringify(points[index]);
    assert.deepEqual(run.events, whole.events, `same journal after a crash at ${at}`);
    assert.deepEqual(
      run.feed,
      whole.events,
      `the feed resumed without a lost or repeated event at ${at}`,
    );
    assert.deepEqual(run.work, whole.work, `each effect did its work once at ${at}`);
    const inputs = new Map();
    for (const call of run.calls) {
      assert.deepEqual(
        call,
        inputs.get(call.effect) ?? call,
        `a repeated call has the same effect ID and input at ${at}`,
      );
      inputs.set(call.effect, call);
    }
    assert.deepEqual(
      [...inputs.values()],
      whole.calls,
      `the functions saw the same inputs at ${at}`,
    );
  });
  const repeated = runs.filter((run) => run.calls.length > whole.calls.length).length;
  assert.ok(
    repeated >= whole.work.length,
    `${repeated} crashes during a call were resumed by effect ID`,
  );
});
