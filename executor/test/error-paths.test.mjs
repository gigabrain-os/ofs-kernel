// What the host does on paths that only a damaged journal, a stopped host or a wrong call reaches.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, turns, until, wiring } from "./support.mjs";

// A home whose one task waits at its gate, closed again so its journal can be changed.
/** @param {import("node:test").TestContext} t @returns {Promise<{ home: string, id: string }>} */
async function waitingHome(t) {
  const root = await scratch(t);
  const home = join(root, "home");
  const api = await open({ ...wiring(), home, human: {} });
  const { id } = await api.send(start(await factory(root, FACTORIES.checked)));
  await until(api, id);
  await api.close();
  return { home, id };
}

// Rewrite the first event of a type; returning null deletes it.
/** @param {string} home @param {string} type @param {(event: { type: string, data: JsonObject }) => { type: string, data: JsonObject } | null} change */
function rewrite(home, type, change) {
  const db = new DatabaseSync(join(home, "journal.db"));
  const row = db.prepare("SELECT pos, data FROM events WHERE type = ? ORDER BY pos").get(type);
  assert.ok(row, `the journal holds a ${type} event`);
  const changed = change({ type, data: JSON.parse(String(row.data)) });
  const pos = Number(row.pos);
  if (changed === null) db.prepare("DELETE FROM events WHERE pos = ?").run(pos);
  else {
    const update = db.prepare("UPDATE events SET type = ?, data = ? WHERE pos = ?");
    update.run(changed.type, JSON.stringify(changed.data), pos);
  }
  db.close();
}

/** @type {[string, (home: string) => void][]} */
const DAMAGE = [
  [
    "an announced event of another type",
    (home) => rewrite(home, "entered", (e) => ({ ...e, type: "routed" })),
  ],
  [
    "an announced event of no known type",
    (home) => rewrite(home, "routed", (e) => ({ ...e, type: "bogus" })),
  ],
  [
    "an announced event with other data",
    (home) => rewrite(home, "gate.opened", (e) => ({ ...e, data: { ...e.data, outputs: "yes" } })),
  ],
  [
    "a start whose request is no text",
    (home) => rewrite(home, "started", (e) => ({ ...e, data: { ...e.data, request: 7 } })),
  ],
  [
    "a start that continues a task and does not say what it begins with",
    (home) => rewrite(home, "started", (e) => ({ ...e, data: { ...e.data, from: "other" } })),
  ],
  ["an announced event deleted", (home) => rewrite(home, "entered", () => null)],
  ["a recorded input deleted", (home) => rewrite(home, "returned", () => null)],
  [
    "a recorded input of no known type",
    (home) => rewrite(home, "returned", (e) => ({ ...e, type: "bogus" })),
  ],
  [
    "a workspace result recorded as returned",
    (home) => rewrite(home, "prepared", (e) => ({ ...e, type: "returned" })),
  ],
  [
    "a work result recorded as prepared",
    (home) => rewrite(home, "returned", (e) => ({ ...e, type: "prepared" })),
  ],
  [
    "a result without its effect",
    (home) =>
      rewrite(home, "returned", ({ type, data: { effect: _effect, ...data } }) => ({ type, data })),
  ],
  [
    "a result whose text is no text",
    (home) => rewrite(home, "returned", (e) => ({ ...e, data: { ...e.data, text: 7 } })),
  ],
  [
    "an event added at the end",
    (home) => {
      const db = new DatabaseSync(join(home, "journal.db"));
      db.exec(
        "INSERT INTO events (id, seq, type, data) SELECT id, seq + 1, 'routed', data FROM events ORDER BY pos DESC LIMIT 1",
      );
      db.close();
    },
  ],
];

for (const [name, damage] of DAMAGE) {
  await test(`a journal with ${name} is refused, and the home stays free`, async (t) => {
    const { home, id } = await waitingHome(t);
    damage(home);
    const options = { ...wiring(), home, human: {} };
    /** @param {unknown} error */
    const unreadable = (error) => {
      assert.match(String(error), new RegExp(`event \\d+ of task ${id} does not replay`));
      assert.match(/** @type {Fault} */ (error).next, /Restore the journal from a copy/);
      return refusal("unsupported")(error);
    };
    await assert.rejects(open(options), unreadable);
    // The refused open released the home: the next one in this process meets the journal again.
    await assert.rejects(open(options), unreadable);
  });
}

await test("a pinned plan without the worker of a stage stops the host before the turn is called", async (t) => {
  const { home, id } = await waitingHome(t);
  const db = new DatabaseSync(join(home, "journal.db"));
  const compiled = JSON.parse(String(db.prepare("SELECT text FROM compilations").get()?.text));
  delete compiled.workers.maker;
  // The changed text is stored under its own hash, as a start would have stored it.
  const text = JSON.stringify(compiled);
  const hash = createHash("sha256").update(text).digest("hex");
  db.prepare("UPDATE compilations SET hash = ?, text = ?").run(hash, text);
  db.prepare("UPDATE tasks SET plan = ?").run(hash);
  db.prepare("UPDATE events SET data = json_set(data, '$.plan', ?) WHERE seq = 1").run(hash);
  db.close();
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  const { gate, seq } = await api.read(id);
  // Redo sends the task back to the stage whose worker the plan no longer holds.
  await api.send({ kind: "answer", key: "redo", id, gate: gate?.id, text: "redo" }, human);
  await assert.rejects(until(api, id, seq), (error) => {
    assert.match(String(error), new RegExp(`the pinned plan of task ${id} has no worker maker`));
    return refusal("uncertain")(error);
  });
  assert.deepEqual(
    wired.calls.filter((call) => call.worker === "maker"),
    [],
  );
});

await test("an undamaged journal opens again and its task goes on", async (t) => {
  const { home, id } = await waitingHome(t);
  const human = {};
  const api = await open({ ...wiring(), home, human });
  t.after(() => api.close());
  const { gate } = await api.read(id);
  await api.send({ kind: "answer", key: "go", id, gate: gate?.id, text: "go" }, human);
  await until(api, id, (await api.read(id)).seq - 1);
  assert.equal((await api.read(id)).status, "completed");
});

await test("a refused watcher rejects every call, not only the first", async (t) => {
  const root = await scratch(t);
  const api = await open({ ...wiring(), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  /** @type {[unknown, unknown, string][]} */
  const refused = [
    ["absent", 0, "missing"],
    [7, 0, "invalid"],
    ["", 0, "invalid"],
    [id, "abc", "invalid"],
    [id, Number.NaN, "invalid"],
    [id, -1, "invalid"],
    [null, 1.5, "invalid"],
  ];
  for (const [task, after, code] of refused) {
    const feed = api.watch(task, after);
    const both = [feed.next(), feed.next()];
    for (const call of [...both, feed.next()]) await assert.rejects(call, refusal(code));
  }
});

await test("a watcher of a closed host ends at once", async (t) => {
  const root = await scratch(t);
  const api = await open({ ...wiring(), home: join(root, "home"), human: {} });
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  await api.close();
  assert.deepEqual(await api.watch(null).next(), { done: true, value: undefined });
  assert.deepEqual(await api.watch(id).next(), { done: true, value: undefined });
});

await test("when the host stops, every open watcher rejects again and again, awaited or not", async (t) => {
  const root = await scratch(t);
  /** @type {unknown[]} */
  const unhandled = [];
  /** @param {unknown} reason */
  const note = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  const insert = StatementSync.prototype.run;
  let failing = false;
  /** @this {StatementSync} @param {import("node:sqlite").SQLInputValue[]} values */
  function failingRun(...values) {
    if (failing) throw new Error("disk I/O error");
    return Reflect.apply(insert, this, values);
  }
  t.mock.method(StatementSync.prototype, "run", failingRun);
  const api = await open({ ...wiring(), home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const { id, seq } = await api.send(start(await factory(root, FACTORIES.gated)));
  const task = api.watch(id, seq);
  const home = api.watch(null, seq);
  // Two calls wait on each feed, and nobody awaits them until the host has stopped.
  const waiting = [task.next(), task.next(), home.next(), home.next()];
  failing = true;
  await turns(10);
  await assert.rejects(api.read(id), refusal("uncertain"));
  assert.deepEqual(unhandled, [], "a waiting call that nobody awaits is no unhandled rejection");
  for (const call of [...waiting, task.next(), home.next(), task.next()]) {
    await assert.rejects(call, refusal("uncertain"));
  }
});

await test("a judge call records the size of its input, as a work call does", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  const first = await until(api, id);
  const { gate } = await api.read(id);
  await api.send({ kind: "answer", key: "go", id, gate: gate?.id, text: "go" }, human);
  const events = [...first, ...(await until(api, id, first.length))];
  const returned = events.filter((event) => event.type === "returned");
  assert.deepEqual([...new Set(returned.map((event) => event.data.kind))].toSorted(), [
    "judge",
    "work",
  ]);
  for (const { data } of returned) {
    const input = wired.calls.find((call) => call.effect === data.effect);
    assert.equal(data.bytes, Buffer.byteLength(JSON.stringify(input)), `bytes of ${data.kind}`);
  }
});

await test("a turn receives its fields in one order, call after call", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home: join(root, "home"), human });
  t.after(() => api.close());
  const yaml = FACTORIES.gated.replace(
    "prompt: Draft it.",
    "prompt: Draft it.\n      inputs: a request\n      outputs: a draft",
  );
  const { id } = await api.send(start(await factory(root, yaml)));
  const first = await until(api, id);
  const { gate } = await api.read(id);
  await api.send({ kind: "answer", key: "go", id, gate: gate?.id, text: "go" }, human);
  await until(api, id, first.length);
  const head =
    "effect task request stage visit dir results kind worker model settings session system prompt previous answers";
  const orders = new Set(wired.calls.map((call) => `${call.kind}: ${Object.keys(call).join(" ")}`));
  assert.deepEqual([...orders].toSorted(), [`judge: ${head}`, `work: ${head} inputs outputs`]);
});

await test("a watcher whose cursor lies ahead does not get the event at its cursor", async (t) => {
  const root = await scratch(t);
  const human = {};
  const api = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => api.close());
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const { gate, seq } = await api.read(id);
  // Events after seq + 1 are asked for while seq is the last one: seq + 1 itself is not among them.
  const ahead = api.watch(id, seq + 1);
  const first = ahead.next();
  await turns(3);
  await api.send({ kind: "answer", key: "go", id, gate: gate?.id, text: "go" }, human);
  const item = (await first).value;
  assert.equal(item !== undefined && "seq" in item ? item.seq : null, seq + 2);
  await ahead.return?.();
});

await test("a repository reaches workspace as owner then name, however the file orders them", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const api = await open({ ...wired, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const yaml = FACTORIES.checked.replace(
    "{owner: acme, name: tools}",
    "{name: tools, owner: acme}",
  );
  assert.notEqual(yaml, FACTORIES.checked);
  const { id } = await api.send(start(await factory(root, yaml)));
  await until(api, id);
  assert.equal(JSON.stringify(wired.calls[0]?.repositories), '[{"owner":"acme","name":"tools"}]');
});

// A home in which one task has ended and has a remark after its end, and another waits at a gate.
/** @param {import("node:test").TestContext} t @param {string} end */
async function endedHome(t, end) {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const human = {};
  // A turn that answers work with a verdict fails the task at its first stage.
  const first = await open({ ...wiring(() => ({ yes: true })), home, human });
  const failed = end === "failed" ? (await first.send(start(dir, "failed"))).id : null;
  if (failed !== null) await until(first, failed);
  await first.close();
  const api = await open({ ...wiring(), home, human });
  const { id } = failed === null ? await api.send(start(dir, "ended")) : { id: failed };
  if (end !== "failed") {
    await until(api, id);
    const gate = (await api.read(id)).gate?.id;
    const command = end === "completed" ? { kind: "answer", gate, text: "go" } : { kind: "cancel" };
    const { seq } = await api.send({ ...command, key: "end", id }, human);
    await until(api, id, seq);
  }
  assert.equal((await api.read(id)).status, end);
  await api.send({ kind: "annotate", key: "remark", id, type: "note" }, human);
  const waiting = (await api.send(start(dir, "waiting"))).id;
  await until(api, waiting);
  await api.close();
  return { home, id, waiting };
}

for (const end of ["completed", "cancelled", "failed"]) {
  await test(`after ${end}, remarks leave a task ended and any other event makes open fail`, async (t) => {
    const { home, id, waiting } = await endedHome(t, end);
    const wired = wiring();
    const api = await open({ ...wired, home, human: {} });
    /** @type {FeedItem[]} */
    const events = [];
    for await (const event of api.watch(id)) events.push(event);
    assert.deepEqual(
      events.slice(-2).map((event) => event.type),
      [end, "annotated"],
    );
    assert.equal((await api.read(waiting)).status, "waiting");
    await api.close();
    const db = new DatabaseSync(join(home, "journal.db"));
    // One more event of the ended task: next in seq, last in pos, and not a remark.
    db.prepare(
      "INSERT INTO events (id, seq, type, data) SELECT id, seq + 1, 'routed', data FROM events WHERE id = ? ORDER BY seq DESC LIMIT 1",
    ).run(id);
    db.close();
    await assert.rejects(open({ ...wired, home, human: {} }), (error) => {
      const event = events.length + 1;
      assert.match(String(error), new RegExp(`event ${event} of task ${id} does not replay`));
      return refusal("unsupported")(error);
    });
    assert.deepEqual(wired.calls, [], "no function was called");
  });
}

/** @type {[string, string, RegExp][]} */
const EMPTIED = [
  ["no event at all", "DELETE FROM events", /has no events/],
  [
    "no event but a remark",
    `UPDATE events SET type = 'annotated', data = '{"type":"note"}' WHERE seq = 1; DELETE FROM events WHERE seq > 1`,
    /event 1 of task .* does not replay/,
  ],
];

for (const [name, damage, message] of EMPTIED) {
  await test(`a task with ${name} counts as unfinished, and open fails`, async (t) => {
    const { home } = await waitingHome(t);
    const db = new DatabaseSync(join(home, "journal.db"));
    db.exec(damage);
    db.close();
    const wired = wiring();
    await assert.rejects(open({ ...wired, home, human: {} }), (error) => {
      assert.match(String(error), message);
      return refusal("unsupported")(error);
    });
    assert.deepEqual(wired.calls, [], "no function was called");
  });
}
