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
import {
  FACTORIES,
  factory,
  refusal,
  scratch,
  start,
  turns,
  until,
  waitFor,
  wiring,
} from "./support.mjs";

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

await test("a refused start and a repeated key store no compilation", async () => {
  const root = await scratch();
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

await test("two tasks from one compilation under different bound versions share it and keep their versions", async () => {
  const root = await scratch();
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
  assert.deepEqual(
    tasks.map((task) => Number(JSON.parse(String(task.versions)).turn)).toSorted((a, b) => a - b),
    [1, 2],
  );
});

await test("plan on started is the hash of the compilation, equal exactly when the compilations are", async (t) => {
  const root = await scratch();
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

// A turn that never answers the looping factory, so its task has a call pending at every open.
/** @type {TurnScript} */
const stuck = (x) => (x.stage === "spin" ? new Promise(() => {}) : undefined);

// A home with a task at its gate and, from another factory, a task whose call is pending.
async function twoTasks() {
  const root = await scratch();
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const human = {};
  const wired = wiring(stuck);
  const api = await open({ ...wired, home, human });
  const { id } = await api.send(start(dir));
  const events = await until(api, id);
  await api.send(start(await factory(root, FACTORIES.looping), "busy"));
  await waitFor(() => wired.calls.some((call) => call.stage === "spin"));
  await api.close();
  return { root, home, dir, human, id, events, row: await compiled(dir) };
}

/** @param {string} home @returns {number} How many rows the journal holds, of every kind. */
function size(home) {
  const tables = ["compilations", "tasks", "commands", "events"];
  const count = tables.map((table) => `(SELECT count(*) FROM ${table})`).join(" + ");
  return journal(home, (db) => Number(db.prepare(`SELECT ${count} AS n`).get()?.n));
}

/** @type {[string, string][]} */
const DAMAGE = [
  ["changed", "UPDATE compilations SET text = text || ' ' WHERE hash = ?"],
  ["removed", "DELETE FROM compilations WHERE hash = ?"],
];

for (const [name, damage] of DAMAGE) {
  await test(`a compilation ${name} in the journal fails open for an unfinished task, and each use of an ended one`, async (t) => {
    const { home, dir, human, id, events, row } = await twoTasks();
    const harm = () => journal(home, (db) => void db.prepare(damage).run(row[0]));
    harm();
    const wired = wiring();
    /** @param {unknown} error */
    const unreadable = (error) => {
      assert.match(String(error), new RegExp(`the compilation of task ${id} `));
      return refusal("unsupported")(error);
    };
    // Had the home opened, the pending call of the other task would have been made.
    await assert.rejects(open({ ...wired, home, human }), unreadable);
    await turns(3);
    assert.deepEqual(wired.calls, [], "no function was called");
    // The same task once it has ended: the home opens, and what needs its state fails alone.
    journal(home, (db) => {
      db.prepare("INSERT OR REPLACE INTO compilations VALUES (?, ?)").run(...row);
    });
    const second = await open({ ...wiring(stuck), home, human });
    await second.send({ kind: "cancel", key: "stop", id }, human);
    await second.close();
    harm();
    const before = size(home);
    const api = await open({ ...wiring(stuck), home, human });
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
    await api.close();
    assert.equal(size(home), before);
  });
}

await test("a start that compiles to the hash of a changed row is refused, and the host goes on", async (t) => {
  const { root, home, dir, human, id, row } = await twoTasks();
  const ended = await open({ ...wiring(stuck), home, human });
  await ended.send({ kind: "cancel", key: "stop", id }, human);
  await ended.close();
  journal(home, (db) =>
    db.exec("UPDATE compilations SET text = text || ' ' WHERE text LIKE '%Draft it.%'"),
  );
  const [kept, before] = [rows(home), size(home)];
  const wired = wiring(stuck);
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  await waitFor(() => wired.calls.length === 1);
  for (let again = 0; again < 2; again++) {
    await assert.rejects(api.send(start(dir, "again")), (error) => {
      assert.match(String(error), new RegExp(`the compilation stored as ${row[0]} `));
      return refusal("unsupported")(error);
    });
  }
  await turns(3);
  assert.equal(wired.calls.length, 1, "no function was called for the refused start");
  // The host still runs: a start from other files is taken.
  const other = await factory(root, FACTORIES.gated.replace("Draft it.", "Draft more."));
  await until(api, (await api.send(start(other, "fresh"))).id);
  await api.close();
  assert.deepEqual(rows(home), [...kept, await compiled(other)].toSorted(byHash));
  assert.equal(size(home) - before, 2 + 1 + 6, "one compilation, the task and command, its events");
});

// Each takes the hash of another stored compilation and the ID of the task.
/** @type {[string, string][]} */
const REPOINTED = [
  ["names another stored compilation than the task row", "UPDATE tasks SET plan = ? WHERE id = ?"],
  [
    "names no compilation",
    "UPDATE events SET data = json_remove(data, '$.plan') WHERE ? <> '' AND id = ? AND seq = 1",
  ],
];

for (const [name, change] of REPOINTED) {
  await test(`a journal whose started ${name} fails the load`, async () => {
    const { root, home, human, id } = await twoTasks();
    const other = await factory(root, FACTORIES.gated.replace("Draft it.", "Draft more."));
    const first = await open({ ...wiring(stuck), home, human });
    await until(first, (await first.send(start(other, "other"))).id);
    await first.close();
    const [hash] = await compiled(other);
    journal(home, (db) => void db.prepare(change).run(hash, id));
    const wired = wiring();
    await assert.rejects(open({ ...wired, home, human }), (error) => {
      assert.match(String(error), new RegExp(`event 1 of task ${id} does not replay`));
      return refusal("unsupported")(error);
    });
    await turns(3);
    assert.deepEqual(wired.calls, [], "no function was called");
  });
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

await test("the stored compilations are those of the committed starts, and a restart changes no task", async () => {
  const root = await scratch();
  // Two factory directories serve every run, each run in a home of its own.
  const dirs = [await factory(root, FACTORIES.gated), await factory(root, FACTORIES.gated)];
  let run = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { maxLength: 12 }), async (ops) => {
      const home = join(root, `home-${run++}`);
      for (const dir of dirs) await writeFile(join(dir, "factory.yaml"), FACTORIES.gated);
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
    settings(10),
  );
});

// A factory without nested scopes compiled to one text from before them (DECISIONS.md 13) until the
// check went out of every plan (DECISIONS.md 24). These are the hashes since then.
const FLAT = {
  writing: "49ff5fd545c236c38dc5864776605bc25b8649b3ca360ae95f71d83be570d0fe",
  maintenance: "7b357e69acdb8719f1345c8863075d93bdac907b8a493c6997e9fe3fe4289067",
  repair: "68101ccfd8dbbc718373b4b3725934783e7222cee352075765b9c8122ee77391",
  listing: "3b14b8f36e7b49530926c211b4dbe15c588db8996623c75f3e062e149c79bcf6",
};

await test("each flat fixture has the compilation hash recorded here, as plan on started", async (t) => {
  const wired = wiring();
  const sound = /** @type {TrustedFunction} */ (wired.after?.sound);
  const api = await open({
    ...wired,
    after: { parses: sound },
    home: join(await scratch(), "home"),
    human: {},
  });
  t.after(() => api.close());
  /** @type {Record<string, unknown>} */
  const plans = {};
  for (const name of Object.keys(FLAT)) {
    const dir = join(import.meta.dirname, "../../packet/fixtures", name);
    const { id } = await api.send(start(dir, name));
    const { value: first } = await api.watch(id)[Symbol.asyncIterator]().next();
    plans[name] = first?.data.plan;
  }
  assert.deepEqual(plans, FLAT);
});
