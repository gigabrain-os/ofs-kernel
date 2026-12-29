// A compilation is stored once (DECISIONS.md 11): under the SHA-256 of its text, shared by the
// tasks compiled to the same text, named by plan on started, and checked whenever it is loaded.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import * as fc from "fast-check";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import { settings } from "./property.mjs";
import { FACTORIES, factory, refusal, scratch, start, until, wiring } from "./support.mjs";

// The hash and text of what the compiler returns for a factory now, by the test's own SHA-256.
/** @param {string} dir @returns {Promise<[string, string]>} */
async function compiled(dir) {
  const text = JSON.stringify(await compile(dir));
  return [createHash("sha256").update(text).digest("hex"), text];
}

// Read or change the journal of a home no host has open.
/** @template T @param {string} home @param {(db: DatabaseSync) => T} use @returns {T} */
function journal(home, use) {
  const db = new DatabaseSync(join(home, "journal.db"));
  try {
    return use(db);
  } finally {
    db.close();
  }
}

/** @param {string} hash @param {string} text @returns {[string, string]} */
const pair = (hash, text) => [hash, text];

/** @param {[string, string]} a @param {[string, string]} b */
const byHash = (a, b) => a[0].localeCompare(b[0]);

/** @param {string} home @returns {[string, string][]} */
function rows(home) {
  const all = journal(home, (db) => db.prepare("SELECT hash, text FROM compilations").all());
  return all.map((row) => pair(String(row.hash), String(row.text))).toSorted(byHash);
}

// The snapshot and the events of every task, each at a gate or ended.
/** @param {Api} api @param {string[]} ids */
async function seen(api, ids) {
  const tasks = [];
  for (const id of ids) tasks.push({ snapshot: await api.read(id), events: await until(api, id) });
  return tasks;
}

/** @param {Api} api @param {string} id @returns {Promise<unknown>} */
async function planOf(api, id) {
  const first = await api.watch(id).next();
  assert.equal(first.value?.type, "started");
  return first.value?.data.plan;
}

// A start, an edit of a factory file that changes what the compiler returns or only a comment,
// an end of a task, or a restart of the host.
const opArb = fc.oneof(
  { arbitrary: fc.record({ op: fc.constant("start"), dir: fc.nat(1) }), weight: 3 },
  {
    arbitrary: fc.record({ op: fc.constant("edit"), dir: fc.nat(1), real: fc.boolean() }),
    weight: 3,
  },
  fc.record({ op: fc.constant("end"), task: fc.nat(7), go: fc.boolean() }),
  fc.record({ op: fc.constant("restart") }),
);

await test("the stored compilations are those of the committed starts, and a restart changes no task", async (t) => {
  const root = await scratch(t);
  let run = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { maxLength: 12 }), async (ops) => {
      const home = join(root, `home-${run++}`);
      const dirs = [await factory(root, FACTORIES.gated), await factory(root, FACTORIES.gated)];
      const human = {};
      let api = await open({ ...wiring(), home, human });
      /** @type {Map<string, string>} */
      const stored = new Map();
      /** @type {string[]} */
      const ids = [];
      let edits = 0;
      const restart = async () => {
        const before = await seen(api, ids);
        await api.close();
        assert.deepEqual(rows(home), [...stored].toSorted(byHash));
        api = await open({ ...wiring(), home, human });
        assert.deepEqual(await seen(api, ids), before);
      };
      for (const step of ops) {
        const dir = dirs["dir" in step ? step.dir : 0] ?? "";
        if (step.op === "start") {
          const { id } = await api.send(start(dir, `start-${ids.length}`));
          stored.set(...(await compiled(dir)));
          ids.push(id);
          await until(api, id);
        } else if (step.op === "edit" && "real" in step) {
          const file = join(dir, "factory.yaml");
          const prompt = step.real ? `Draft it again, ${edits}.` : "Draft it.";
          const yaml = FACTORIES.gated.replace("Draft it.", prompt);
          await writeFile(file, `${yaml}# edit ${edits++}\n`);
        } else if (step.op === "end" && "task" in step && ids.length > 0) {
          const id = ids[step.task % ids.length] ?? "";
          const { gate } = await api.read(id);
          if (gate === null || gate === undefined) continue;
          const command = step.go
            ? { kind: "answer", gate: gate.id, text: "go" }
            : { kind: "cancel" };
          const { seq } = await api.send({ ...command, key: `end-${id}`, id }, human);
          await until(api, id, seq);
        } else if (step.op === "restart") await restart();
      }
      await restart();
      await api.close();
    }),
    settings(25),
  );
});

await test("a refused start and a repeated key store no compilation", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const api = await open({ ...wiring(), home, human: {} });
  await assert.rejects(api.send({ ...start(dir, "astray"), stage: "nowhere" }), refusal("invalid"));
  await assert.rejects(api.send({ ...start(dir, "after"), from: "nobody" }), refusal("missing"));
  const { id } = await api.send(start(dir));
  await until(api, id);
  // The factory has changed; the repeated key is answered from the record and compiles nothing.
  await writeFile(join(dir, "factory.yaml"), FACTORIES.gated.replace("Draft it.", "Draft more."));
  const one = await compiled(await factory(root, FACTORIES.gated));
  assert.equal((await api.send(start(dir))).id, id);
  await api.close();
  assert.deepEqual(rows(home), [one]);
});

await test("two tasks from one compilation under different bound versions share it and keep their versions", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const first = await open({ ...wiring(), home, human: {} });
  const old = (await first.send(start(dir, "old"))).id;
  await until(first, old);
  await first.close();
  const changed = wiring();
  Object.assign(changed.turn, { version: "2" });
  const api = await open({ ...changed, home, human: {} });
  const now = (await api.send(start(dir, "new"))).id;
  await until(api, now);
  // The earlier task is held under the version it was pinned at; the later one is not.
  const errors = [(await api.read(old)).error?.code, (await api.read(now)).error?.code];
  assert.deepEqual(errors, ["unbound", undefined]);
  await api.close();
  assert.deepEqual(rows(home), [await compiled(dir)]);
  const tasks = journal(home, (db) => db.prepare("SELECT plan, versions FROM tasks").all());
  const [hash] = await compiled(dir);
  assert.deepEqual(
    tasks.map((task) => task.plan),
    [hash, hash],
  );
  assert.deepEqual(tasks.map((task) => JSON.parse(String(task.versions)).turn).toSorted(), [
    "1",
    "2",
  ]);
});

await test("plan on started is the hash of the compilation, equal exactly when the compilations are", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const human = {};
  const first = await open({ ...wiring(), home, human });
  /** @param {Api} api @param {string} key */
  const begin = async (api, key) => {
    const { id } = await api.send(start(dir, key));
    await until(api, id);
    return id;
  };
  const one = await begin(first, "one");
  const [hash] = await compiled(dir);
  // A comment changes the file and nothing the compiler returns; a prompt changes both.
  await writeFile(join(dir, "factory.yaml"), `${FACTORIES.gated}# a comment\n`);
  const same = await begin(first, "same");
  await writeFile(join(dir, "factory.yaml"), FACTORIES.gated.replace("Draft it.", "Draft more."));
  const other = await begin(first, "other");
  const plans = [await planOf(first, one), await planOf(first, same), await planOf(first, other)];
  assert.match(String(plans[0]), /^[0-9a-f]{64}$/);
  assert.deepEqual(plans, [hash, hash, (await compiled(dir))[0]]);
  assert.notEqual(plans[2], hash);
  await first.close();
  const api = await open({ ...wiring(), home, human });
  t.after(() => api.close());
  assert.deepEqual(
    [await planOf(api, one), await planOf(api, same), await planOf(api, other)],
    plans,
    "the same after a restart",
  );
  // The home feed carries the same events.
  const feed = api.watch(null);
  const started = [];
  while (started.length < 3) {
    const { value } = await feed.next();
    if (value?.type === "started") started.push(value.data.plan);
  }
  await feed.return?.();
  assert.deepEqual(started, plans);
});

/** @type {[string, string][]} */
const DAMAGE = [
  ["changed", "UPDATE compilations SET text = text || ' '"],
  ["removed", "DELETE FROM compilations"],
];

for (const [name, damage] of DAMAGE) {
  await test(`a compilation ${name} in the journal fails open for an unfinished task, and each use of an ended one`, async (t) => {
    const root = await scratch(t);
    const home = join(root, "home");
    const dir = await factory(root, FACTORIES.gated);
    const human = {};
    const first = await open({ ...wiring(), home, human });
    const { id } = await first.send(start(dir));
    const events = await until(first, id);
    await first.close();
    const kept = rows(home);
    journal(home, (db) => db.exec(damage));
    const wired = wiring();
    /** @param {unknown} error */
    const unreadable = (error) => {
      assert.match(String(error), new RegExp(`the compilation of task ${id} `));
      return refusal("unsupported")(error);
    };
    await assert.rejects(open({ ...wired, home, human }), unreadable);
    assert.deepEqual(wired.calls, [], "no function was called");
    // The same task once it has ended: the home opens, and what needs its state fails alone.
    journal(home, (db) => {
      db.exec("DELETE FROM compilations");
      db.prepare("INSERT INTO compilations VALUES (?, ?)").run(...(kept[0] ?? []));
    });
    const second = await open({ ...wiring(), home, human });
    await second.send({ kind: "cancel", key: "stop", id }, human);
    await second.close();
    journal(home, (db) => db.exec(damage));
    const api = await open({ ...wired, home, human });
    t.after(() => api.close());
    await assert.rejects(api.read(id), unreadable);
    const remark = { kind: "annotate", key: "remark", id, type: "note" };
    await assert.rejects(api.send(remark, human), unreadable);
    await assert.rejects(api.send({ ...start(dir, "next"), from: id }), unreadable);
    await assert.rejects(api.send(start(dir)), unreadable);
    // Watching loads no compilation, and nothing was written by what failed.
    const types = [];
    for await (const event of api.watch(id)) types.push(event.type);
    assert.deepEqual(types, [...events.map((event) => event.type), "cancelled"]);
    assert.deepEqual(wired.calls, [], "no function was called");
  });
}
