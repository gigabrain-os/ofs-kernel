// What a task that continues another begins with (API.md, DECISIONS.md 15): started records it,
// so a task is loaded from its own events alone, however long the chain it stands in.
import { strict as assert } from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { Journal } from "../src/host/journal.mjs";
import { FACTORIES, factory, scratch, start, until, waitFor, wiring } from "./support.mjs";

const YAML = {
  gated: FACTORIES.gated,
  checked: FACTORIES.checked,
  // The checked factory with its last stage under another name.
  renamed: FACTORIES.checked.replaceAll("show", "present"),
};

// The request says at which visit a task stops: at a turn that never answers, or one that fails.
/** @type {TurnScript} */
function script({ kind, request, visit }) {
  if (kind !== "work") return undefined;
  if (request === `hang at visit ${visit}`) return new Promise(() => {});
  if (request === `break at visit ${visit}`) throw new Error("no more");
  return undefined;
}

// The work call of a task that never answers, once it was made.
/** @param {Wired} wired @param {string} id @returns {Promise<JsonObject>} */
async function hanging(wired, id) {
  const stopped = () =>
    wired.calls.find(
      (call) =>
        call.task === id && call.kind === "work" && call.request === `hang at visit ${call.visit}`,
    );
  await waitFor(() => stopped() !== undefined);
  return stopped() ?? {};
}

// Run a task as its request and the answers say, and cancel it where it stops before its end.
/** @param {Api} api @param {object} human @param {Wired} wired @param {JsonObject} command @param {PastTask["answers"]} [answers] @returns {Promise<Snapshot>} */
async function ended(api, human, wired, command, answers = []) {
  const { id } = await api.send(command);
  let seen = 0;
  for (const [text, note] of answers) {
    seen = (await until(api, id, seen)).at(-1)?.seq ?? 0;
    const { gate } = await api.read(id);
    const given = note === null ? { text } : { text, note };
    await api.send({ kind: "answer", key: `${id}-${seen}`, id, gate: gate?.id, ...given }, human);
  }
  if (String(command.request).startsWith("hang")) await hanging(wired, id);
  else await until(api, id, seen);
  const stopped = await api.read(id);
  if (["completed", "failed"].includes(stopped.status)) return stopped;
  return api.send({ kind: "cancel", key: `stop-${id}`, id }, human);
}

/** @param {string | undefined} id */
const space = (id) => join(tmpdir(), `space-${id}`);

/** @param {string} text @param {string | null} note */
const review = (text, note) => ({ review: { text, note } });

// Each task of past continues the one before it, and the last task the last of them.
/** @type {InheritedCase[]} */
const CASES = [
  {
    name: "no other",
    past: [],
    flow: "gated",
    inherited: () => null,
    previous: null,
    answers: {},
  },
  {
    name: "a completed task",
    past: [
      {
        status: "completed",
        flow: "gated",
        answers: [
          ["redo", "shorter"],
          ["go", "fine"],
        ],
      },
    ],
    flow: "gated",
    inherited: ([first]) => ({
      chain: first,
      dir: null,
      last: "draft",
      results: { draft: { visit: 0, text: "draft 2", answers: review("go", "fine") } },
    }),
    previous: "draft 2",
    answers: review("go", "fine"),
  },
  {
    name: "a failed task",
    past: [
      {
        status: "failed",
        flow: "checked",
        request: "break at visit 3",
        answers: [["redo", "again"]],
      },
    ],
    flow: "checked",
    inherited: ([first]) => ({
      chain: first,
      dir: space(first),
      last: "show",
      results: {
        make: { visit: 0, text: "make 1", added: "sound 1", answers: {} },
        show: { visit: 0, text: "show 2", answers: review("redo", "again") },
      },
    }),
    previous: "show 2",
    answers: review("redo", "again"),
  },
  {
    name: "a cancelled task",
    past: [{ status: "cancelled", flow: "checked" }],
    flow: "checked",
    inherited: ([first]) => ({
      chain: first,
      dir: space(first),
      last: "show",
      results: {
        make: { visit: 0, text: "make 1", added: "sound 1", answers: {} },
        show: { visit: 0, text: "show 2", answers: {} },
      },
    }),
    previous: "show 2",
    answers: {},
  },
  {
    name: "a task that finished no visit",
    past: [{ status: "cancelled", flow: "checked", request: "hang at visit 1" }],
    flow: "checked",
    inherited: ([first]) => ({ chain: first, dir: space(first), last: null, results: {} }),
    previous: null,
    answers: {},
  },
  {
    name: "a task whose last stage the corrected plan lacks",
    past: [{ status: "completed", flow: "checked", answers: [["go", null]] }],
    flow: "renamed",
    inherited: ([first]) => ({
      chain: first,
      dir: space(first),
      last: "show",
      results: { make: { visit: 0, text: "make 1", added: "sound 1", answers: {} } },
    }),
    previous: null,
    answers: {},
  },
  {
    name: "a task that never finished one stage of the plan",
    past: [{ status: "cancelled", flow: "checked", request: "hang at visit 2" }],
    flow: "checked",
    inherited: ([first]) => ({
      chain: first,
      dir: space(first),
      last: "make",
      results: { make: { visit: 0, text: "make 1", added: "sound 1", answers: {} } },
    }),
    previous: "make 1",
    answers: {},
  },
  {
    name: "a continuation that finished no visit of its own",
    past: [
      { status: "completed", flow: "checked", answers: [["go", "fine"]] },
      { status: "cancelled", flow: "checked", request: "hang at visit 1" },
    ],
    flow: "checked",
    inherited: ([first, second]) => ({
      chain: first,
      dir: space(second),
      last: "show",
      results: {
        make: { visit: 0, text: "make 1", added: "sound 1", answers: {} },
        show: { visit: 0, text: "show 2", answers: review("go", "fine") },
      },
    }),
    previous: "show 2",
    answers: review("go", "fine"),
  },
  {
    name: "the second task of a chain",
    past: [
      { status: "completed", flow: "checked", answers: [["go", "fine"]] },
      {
        status: "cancelled",
        flow: "checked",
        request: "hang at visit 4",
        answers: [["redo", "longer"]],
      },
    ],
    flow: "checked",
    inherited: ([first, second]) => ({
      chain: first,
      dir: space(second),
      last: "make",
      results: {
        make: { visit: 0, text: "make 3", added: "sound 3", answers: {} },
        show: { visit: 0, text: "show 2", answers: review("redo", "longer") },
      },
    }),
    previous: "make 3",
    answers: {},
  },
];

/** @param {Api} api @param {string} id @returns {Promise<unknown>} */
async function inheritedOf(api, id) {
  const { value } = await api.watch(id).next();
  assert.equal(value?.type, "started");
  return value?.data.inherited;
}

for (const { name, past, flow, inherited, previous, answers } of CASES) {
  await test(`started records what a task that continues ${name} begins with, and a restart changes nothing of it`, async (t) => {
    const root = await scratch();
    const home = join(root, "home");
    const human = {};
    const before = wiring(script);
    const first = await open({ ...before, home, human });
    /** @type {string[]} */
    const ids = [];
    /** @param {PastTask["flow"]} which @param {string} [request] */
    const command = async (which, request = "do it") => {
      const from = ids.length === 0 ? {} : { from: ids.at(-1) };
      return { ...start(await factory(root, YAML[which]), `task-${ids.length}`), request, ...from };
    };
    for (const task of past) {
      const sent = await command(task.flow, task.request);
      const { id, status } = await ended(first, human, before, sent, task.answers);
      assert.equal(status, task.status, "the named task ended as the case says");
      ids.push(id);
    }
    const { id } = await first.send(await command(flow, "hang at visit 1"));
    const call = await hanging(before, id);
    assert.deepEqual(await inheritedOf(first, id), inherited(ids));
    assert.deepEqual([call.previous, call.answers], [previous, answers]);
    const snapshot = await first.read(id);
    await first.close();

    // The pending call is made again from the state the journal gives: its whole input is the same.
    const after = wiring(script);
    const api = await open({ ...after, home, human });
    t.after(() => api.close());
    assert.deepEqual(await hanging(after, id), call);
    assert.deepEqual(await inheritedOf(api, id), inherited(ids));
    assert.deepEqual(await api.read(id), snapshot);
  });
}

await test("loading a continuation reads its own events alone, and starting one reads those of the task it names", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const human = {};
  const wired = wiring(script);
  const dir = await factory(root, FACTORIES.gated);
  const first = await open({ ...wired, home, human });
  /** @type {Snapshot[]} */
  const chain = [];
  for (const key of ["one", "two", "three"]) {
    const from = chain.length === 0 ? {} : { from: chain.at(-1)?.id };
    chain.push(await ended(first, human, wired, { ...start(dir, key), ...from }));
  }
  const third = chain[2]?.id ?? "";
  const reads = t.mock.method(Journal.prototype, "page");
  /** The tasks whose events were read since the last look. */
  const read = () => {
    const ids = new Set(reads.mock.calls.map((call) => call.arguments[0]));
    reads.mock.resetCalls();
    return [...ids];
  };
  const { id } = await first.send({ ...start(dir, "four"), from: third });
  assert.deepEqual(read(), [third], "a start reads the task it names");
  await until(first, id);
  await first.close();
  read();
  const api = await open({ ...wiring(), home, human });
  t.after(() => api.close());
  assert.deepEqual(read(), [id], "open loads the one unfinished task");
  assert.deepEqual(await api.read(third), chain[2]);
  assert.deepEqual(read(), [third], "a read loads the task it names");
});

// Write a chain into a closed home: each new task is a copy of `model`, which continues `named`,
// under an ID of its own and continuing the one before it. Returns the ID of the last.
/** @param {string} home @param {string} named @param {string} model @param {number} count @returns {string} */
function lengthen(home, named, model, count) {
  const db = new DatabaseSync(join(home, "journal.db"));
  const pinned = db.prepare("INSERT INTO tasks SELECT ?, plan, versions FROM tasks WHERE id = ?");
  const insert = db.prepare("INSERT INTO events (id, seq, type, data) VALUES (?, ?, ?, ?)");
  const events = db.prepare("SELECT seq, type, data FROM events WHERE id = ? ORDER BY seq");
  const rows = events.all(model).map(({ seq, type, data }) => ({
    seq: Number(seq),
    type: String(type),
    data: String(data),
  }));
  let last = model;
  db.exec("BEGIN");
  for (let index = 0; index < count; index++) {
    const id = `${model}-${index}`;
    pinned.run(id, model);
    for (const { seq, type, data } of rows) {
      const continued = data.replace(`"from":"${named}"`, `"from":"${last}"`);
      insert.run(id, seq, type, seq === 1 ? continued : data.replaceAll(model, id));
    }
    last = id;
  }
  db.exec("COMMIT");
  db.close();
  return last;
}

await test("the last of 5,000 tasks in a chain is read after a reopen and continued in the session of the first", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const human = {};
  const wired = wiring();
  const dir = await factory(root, FACTORIES.gated);
  const first = await open({ ...wired, home, human });
  const one = await ended(first, human, wired, start(dir, "one"));
  const two = await ended(first, human, wired, { ...start(dir, "two"), from: one.id });
  await first.close();
  const last = lengthen(home, one.id, two.id, 4_998);

  const after = wiring();
  const api = await open({ ...after, home, human });
  t.after(() => api.close());
  assert.deepEqual(await api.read(last), { ...two, id: last });
  const { id } = await api.send({ ...start(dir, "next"), from: last });
  await until(api, id);
  assert.deepEqual(await inheritedOf(api, id), {
    chain: one.id,
    dir: null,
    last: "draft",
    results: { draft: { visit: 0, text: "draft 1", answers: {} } },
  });
  assert.deepEqual(
    after.calls.map((call) => [call.task, call.kind, call.session, call.previous]),
    [[id, "work", `${one.id}/worker/lead`, "draft 1"]],
  );
});
