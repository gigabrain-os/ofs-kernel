// annotate (API.md, DECISIONS.md 7): a remark is one event on the task and changes nothing else.
import { strict as assert } from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, until, waitFor, wiring } from "./support.mjs";

/** @param {string} id @param {string} key @param {JsonObject} [more] @returns {JsonObject} */
function remark(id, key, more = {}) {
  return { kind: "annotate", key, id, type: "message", ...more };
}

// The data of a remark without its time, which every event carries as a text.
/** @param {FeedItem | undefined} event @returns {JsonObject} */
function timeless(event) {
  assert.equal(typeof event?.data.at, "string", "like every event it carries at");
  const { at: _at, ...data } = event?.data ?? {};
  return data;
}

// The committed events of a task after `after`, as a watch replays them now.
/** @param {Api} api @param {string} id @param {number} [after] @returns {Promise<TaskEvent[]>} */
async function recorded(api, id, after = 0) {
  const { seq } = await api.read(id);
  /** @type {TaskEvent[]} */
  const events = [];
  if (seq === after) return events;
  for await (const event of api.watch(id, after)) {
    if ("seq" in event) events.push(event);
    if (events.at(-1)?.seq === seq) break;
  }
  return events;
}

await test("a remark is one event that says where the task was and changes nothing else", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const waiting = await api.read(id);
  const calls = wired.calls.length;
  const said = remark(id, "said", { data: { text: "Shorter", list: [1, null] }, by: "user:ana" });

  await assert.rejects(api.send(said), refusal("forbidden"));
  await assert.rejects(api.send(said, {}), refusal("forbidden"));
  for (const type of [undefined, "", 7, null, ["message"]]) {
    await assert.rejects(api.send({ ...said, type }, human), refusal("invalid"), String(type));
  }
  const cyclic = {};
  Object.assign(cyclic, { self: cyclic });
  for (const data of ["text", 7, [1], null, new Date(0), () => ({}), cyclic, { n: 10n }]) {
    await assert.rejects(api.send({ ...said, data }, human), refusal("invalid"), typeof data);
  }
  await assert.rejects(api.send({ ...said, extra: 1 }, human), refusal("invalid"));
  await assert.rejects(api.send({ ...said, id: "absent" }, human), refusal("missing"));
  assert.deepEqual(await api.read(id), waiting, "a refusal leaves the task as it was");

  const noted = await api.send(said, human);
  assert.deepEqual(noted, { ...waiting, seq: waiting.seq + 1 });
  assert.deepEqual(await api.send(said, human), noted, "the same command again has no effect");
  await assert.rejects(api.send(said), refusal("forbidden"), "authority comes before the key");
  await assert.rejects(api.send({ ...said, type: "other" }, human), refusal("conflict"));
  await assert.rejects(api.send({ ...said, data: {} }, human), refusal("conflict"));
  const bare = await api.send(remark(id, "bare"), human);
  assert.deepEqual(bare, { ...waiting, seq: waiting.seq + 2 });

  const events = await recorded(api, id, waiting.seq);
  const where = { stage: "draft", visit: 1 };
  assert.deepEqual(
    events.map((event) => [event.seq, event.type, timeless(event)]),
    [
      [
        noted.seq,
        "annotated",
        { type: "message", data: { text: "Shorter", list: [1, null] }, by: "user:ana", ...where },
      ],
      [bare.seq, "annotated", { type: "message", data: {}, by: null, ...where }],
    ],
  );
  assert.equal(wired.calls.length, calls, "a remark calls no function");

  // The gate is still the one that was open, and what follows carries no trace of the remark.
  await api.send({ kind: "answer", key: "go", id, gate: waiting.gate?.id, text: "go" }, human);
  await until(api, id, bare.seq);
  assert.equal((await api.read(id)).status, "completed");
  assert.doesNotMatch(JSON.stringify(wired.calls), /Shorter|message/);
});

await test("the data of a remark holds at most 65536 bytes as UTF-8", async (t) => {
  const root = await scratch(t);
  const human = {};
  const api = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id, seq } = await api.send(start(await factory(root, FACTORIES.gated)));
  // {"text":"…"} spends 11 bytes on its frame; é is two bytes.
  const full = { text: "é".repeat((65536 - 12) / 2) + "x" };
  assert.equal(Buffer.byteLength(JSON.stringify(full)), 65536);
  const over = { text: `${full.text}x` };
  await assert.rejects(api.send(remark(id, "over", { data: over }), human), refusal("invalid"));
  const kept = await api.send(remark(id, "full", { data: full }), human);
  const event = (await recorded(api, id)).find((item) => item.type === "annotated");
  assert.ok(kept.seq > seq);
  assert.deepEqual(event?.data.data, full);
});

await test("a remark made before the first stage is in no stage and no visit", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  /** @type {((result: { dir: string }) => void)[]} */
  const prepare = [];
  const workspace = Object.assign(() => new Promise((resolve) => prepare.push(resolve)), {
    version: "1",
  });
  const human = {};
  const api = await open({ ...wired, workspace, home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.checked)));
  const early = await api.send(remark(id, "early"), human);
  assert.equal(early.status, "running");
  await waitFor(() => prepare.length === 1);
  prepare[0]?.({ dir: join(tmpdir(), "space") });
  const events = await until(api, id);
  const data = timeless(events.find((event) => event.type === "annotated"));
  assert.deepEqual(data, { type: "message", data: {}, by: null, stage: null, visit: null });
  assert.equal(wired.calls.filter((call) => call.kind === "work").length, 2, "the work went on");
});

await test("an annotation is kept across a restart and is on the home feed", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const human = {};
  const first = await open({ ...wiring(), home, human });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  const noted = await first.send(remark(id, "kept", { data: { text: "Keep" } }), human);
  const before = await recorded(first, id);
  await first.close();

  const second = await open({ ...wiring(), home, human: {} });
  t.after(() => second.close());
  assert.deepEqual(await second.read(id), noted);
  const after = await recorded(second, id);
  assert.deepEqual(after, before);
  assert.deepEqual(after.at(-1)?.data.data, { text: "Keep" });
  const feed = second.watch(null);
  const whole = [];
  while (whole.length < after.length) whole.push((await feed.next()).value);
  await feed.return?.();
  assert.deepEqual(whole, after, "the home feed carries the same events");
  assert.equal(after.at(-1)?.type, "annotated");
});

await test("a held task takes a remark and stays held", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const first = await open({ ...wiring(), home, human: {} });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  await until(first, id);
  const waiting = await first.read(id);
  await first.close();

  const changed = wiring();
  changed.turn.version = "2";
  const human = {};
  const holding = await open({ ...changed, home, human });
  const held = await holding.read(id);
  assert.equal(held.error?.code, "unbound");
  const noted = await holding.send(remark(id, "why", { type: "diagnosis" }), human);
  assert.deepEqual(noted, { ...held, seq: held.seq + 1 });
  assert.deepEqual(await holding.read(id), noted);
  await holding.close();

  const wired = wiring();
  const again = {};
  const back = await open({ ...wired, home, human: again });
  t.after(() => back.close());
  assert.deepEqual(await back.read(id), { ...waiting, seq: waiting.seq + 1 });
  const go = { kind: "answer", key: "go", id, gate: waiting.gate?.id, text: "go" };
  await back.send(go, again);
  await until(back, id, noted.seq);
  assert.equal((await back.read(id)).status, "completed");
});

await test("a live watcher closes at the terminal event; a later watch yields the remark after it", async (t) => {
  const root = await scratch(t);
  const human = {};
  const api = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const opened = await until(api, id);
  // This watcher subscribes while the task waits and reads on only after both commands.
  const live = api.watch(id, opened.length);
  const pending = live.next();
  const cancelled = await api.send({ kind: "cancel", key: "stop", id }, human);
  const noted = await api.send(remark(id, "after", { type: "diagnosis" }), human);
  assert.deepEqual(noted, { ...cancelled, seq: cancelled.seq + 1 });
  assert.equal((await pending).value?.type, "cancelled");
  assert.deepEqual(await live.next(), { done: true, value: undefined });

  const whole = [];
  for await (const event of api.watch(id)) whole.push(event);
  assert.deepEqual(
    whole.map((event) => event.type).slice(-3),
    ["gate.opened", "cancelled", "annotated"],
    "a watch of an ended task yields the remark and closes",
  );
  assert.deepEqual(timeless(whole.at(-1)), {
    type: "diagnosis",
    data: {},
    by: null,
    stage: "draft",
    visit: 1,
  });
  const rest = [];
  for await (const event of api.watch(id, cancelled.seq)) rest.push(event);
  assert.deepEqual(rest, whole.slice(-1), "a reconnect after the end yields what followed it");
  for await (const event of api.watch(id, noted.seq + 5)) assert.fail(`nothing, got ${event.type}`);

  // Every refusal a finished task gives still stands; only a remark is taken.
  await assert.rejects(api.send({ kind: "cancel", key: "again", id }, human), refusal("conflict"));
  const second = await api.send(remark(id, "second"), human);
  assert.deepEqual(second, { ...cancelled, seq: cancelled.seq + 2 });
});

await test("a journal without its annotated events is the same task apart from seq", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const human = {};
  const first = await open({ ...wiring(), home, human });
  const dir = await factory(root, FACTORIES.checked);
  const { id } = await first.send(start(dir));
  await first.send(remark(id, "one"), human);
  await until(first, id);
  await first.send(remark(id, "two", { data: { text: "at the gate" } }), human);
  const done = await first.send(start(await factory(root, FACTORIES.looping), "other"));
  await until(first, done.id);
  await first.send(remark(done.id, "three"), human);
  const noted = [await first.read(id), await first.read(done.id)];
  await first.close();

  const journal = new DatabaseSync(join(home, "journal.db"));
  journal.exec("DELETE FROM events WHERE type = 'annotated'");
  const renumber = journal.prepare("UPDATE events SET seq = ? WHERE pos = ?");
  for (const task of [id, done.id]) {
    const rows = journal.prepare("SELECT pos FROM events WHERE id = ? ORDER BY seq").all(task);
    for (const [index, row] of rows.entries()) renumber.run(index + 1, Number(row.pos));
  }
  journal.close();

  const second = await open({ ...wiring(), home, human: {} });
  t.after(() => second.close());
  assert.deepEqual(await second.read(id), { ...noted[0], seq: Number(noted[0]?.seq) - 2 });
  assert.deepEqual(await second.read(done.id), { ...noted[1], seq: Number(noted[1]?.seq) - 1 });
});
