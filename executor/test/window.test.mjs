// One context window for each worker (API.md "Sessions", DECISIONS.md 20): which session a call
// names, how a leaf keeps one of its own, and what tasks do that began before workers shared one.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import { EXTENSION, factory, refusal, scratch, start, until, waitFor, wiring } from "./support.mjs";

// The maker works in the root and leads a part. `make` and `inside` take what a test adds.
/** @param {string} [make] @param {string} [inside] @returns {string} */
const flow = (make = "", inside = "") => `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
  start: {to: make}
  stages:
    make: {worker: maker, prompt: Make it., ${make}to: part}
    part:
      worker: maker
      start: {to: [{stage: inside, when: Always.}]}
      stages:
        inside: {worker: maker, prompt: Do the part., ${inside}to: end}
      to: show
    show:
      worker: lead
      prompt: Show it.
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: make, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`;
const TESTED = `${EXTENSION}: {after: sound}, `;
const OWN = `${EXTENSION}: {contextWindow: own}, `;
const FOLDER = `${EXTENSION}: {folder: own}, `;

/** @type {TurnScript} */
const always = (x) => (x.prompt === "Always." ? { yes: true } : undefined);

/** @param {import("node:test").TestContext} t @param {Wiring} wired @param {string} home */
async function boot(t, wired, home) {
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  return { api, human };
}

// Answer the open gate of a task, and return the events up to its next gate or its end.
/** @param {Api} api @param {object} human @param {string} id @param {string} text */
async function reply(api, human, id, text) {
  const { gate, seq } = await api.read(id);
  await api.send({ kind: "answer", key: `${gate?.id}`, id, gate: gate?.id, text }, human);
  return until(api, id, seq);
}

/** @param {Wired} wired @param {string} id */
function sessionsOf(wired, id) {
  const turns = wired.calls.filter((call) => call.task === id && "kind" in call);
  return turns.map((call) => [call.kind, call.stage, call.session]);
}

// A task sent back once and then accepted: the sessions of its calls, held against its record.
/** @param {import("node:test").TestContext} t @param {string} yaml */
async function played(t, yaml) {
  const root = await scratch();
  const wired = wiring(always);
  const { api, human } = await boot(t, wired, join(root, "home"));
  const { id } = await api.send(start(await factory(root, yaml)));
  const events = await until(api, id);
  events.push(...(await reply(api, human, id, "redo")), ...(await reply(api, human, id, "go")));
  const sessions = sessionsOf(wired, id);
  const recorded = events.filter(({ type, data }) => type === "requested" && "session" in data);
  assert.deepEqual(
    recorded.map(({ data }) => [data.kind, data.stage, data.session]),
    sessions,
  );
  const entered = events.filter((event) => event.type === "entered");
  assert.deepEqual(
    entered.map(({ data }) => ["work", data.stage, data.session]),
    sessions.filter(([kind]) => kind === "work"),
  );
  assert.equal(events[0]?.data.contextWindow, "worker");
  return { id, sessions };
}

await test("a worker has one session in a task, for all its stages and for what it judges", async (t) => {
  const { id, sessions } = await played(t, flow(TESTED));
  const [lead, maker] = [`${id}/worker/lead`, `${id}/worker/maker`];
  const round = [
    ["work", "make", maker],
    ["judge", "start", maker],
    ["work", "inside", maker],
    ["work", "show", lead],
    ["judge", "show", lead],
  ];
  assert.deepEqual(sessions, [...round, ...round, ["judge", "show", lead]]);
});

await test("a leaf with a window of its own keeps one over its visits, also when its worker leads the scope", async (t) => {
  const yaml = flow(OWN, OWN).replace("prompt: Show it.", `prompt: Show it.\n      ${OWN}`);
  // The replacement stands on a line of its own there, without the comma of the short form.
  const { id, sessions } = await played(t, yaml.replace("own}, \n", "own}\n"));
  const round = [
    ["work", "make", `${id}/make`],
    ["judge", "start", `${id}/worker/maker`],
    ["work", "inside", `${id}/inside`],
    ["work", "show", `${id}/show`],
    ["judge", "show", `${id}/worker/lead`],
  ];
  assert.deepEqual(sessions, [...round, ...round, ["judge", "show", `${id}/worker/lead`]]);
});

await test("a worker and a stage of one name never share a session by it", async (t) => {
  // The stage maker is the lead's and keeps a window of its own; the worker maker has another.
  const yaml = flow(OWN)
    .replaceAll("stage: make,", "stage: maker,")
    .replace("start: {to: make}", "start: {to: maker}")
    .replace("    make: {worker: maker,", "    maker: {worker: lead,");
  const { id, sessions } = await played(t, yaml);
  assert.deepEqual(sessions.slice(0, 3), [
    ["work", "maker", `${id}/maker`],
    ["judge", "start", `${id}/worker/maker`],
    ["work", "inside", `${id}/worker/maker`],
  ]);
});

await test("contextWindow takes own on a leaf and nothing else, and the plan holds it only then", async () => {
  const root = await scratch();
  const planOf = async (/** @type {string} */ yaml) =>
    JSON.stringify((await compile(await factory(root, yaml))).plan.stages.make);
  const head = '{"worker":"maker","prompt":"Make it.","inputs":null,"outputs":null';
  const rest = '"gates":[],"to":[{"stage":"part","when":null}]}';
  assert.equal(await planOf(flow()), `${head},${rest}`);
  assert.equal(await planOf(flow(OWN)), `${head},"contextWindow":"own",${rest}`);
  const all = `${EXTENSION}: {contextWindow: own, before: notes, after: sound}, `;
  const added = '"before":"notes","after":"sound","contextWindow":"own"';
  assert.equal(await planOf(flow(all)), `${head},${added},${rest}`);
  const path = `factory.yaml.blueprint.stages.make.${EXTENSION}`;
  for (const value of ["shared", "worker", "Own", '""', "", "true", "[own]", "{own: true}"]) {
    const yaml = flow(`${EXTENSION}: {contextWindow: ${value}}, `);
    await assert.rejects(planOf(yaml), (error) => {
      assert.equal(Object(error).path, path, value);
      return refusal("unsupported")(error);
    });
  }
  const scope = flow().replace(
    "      start: {to: [",
    `      ${OWN.replace(", ", "")}\n      start: {to: [`,
  );
  await assert.rejects(planOf(scope), refusal("unsupported"));
});

// A home as a host wrote it before workers shared a window: a task that completed, one at its gate
// and one whose first turn was open. The source of commit aea7f83 wrote it, made to leave
// contextWindow out of started as hosts did until 953428b. The IDs were renamed.
async function oldHome() {
  const root = await scratch();
  const home = join(root, "home");
  await (await open({ ...wiring(), home, human: {} })).close();
  /** @type {Record<string, (string | number)[][]>} */
  const tables = JSON.parse(
    readFileSync(join(import.meta.dirname, "journal-before-windows.json"), "utf8"),
  );
  const db = new DatabaseSync(join(home, "journal.db"));
  for (const [table, rows] of Object.entries(tables)) {
    for (const row of rows) {
      db.prepare(`INSERT INTO ${table} VALUES (${row.map(() => "?").join(", ")})`).run(...row);
    }
  }
  db.close();
  return { root, home };
}

/** @param {string} chain The sessions of one round of the old rule. */
const oldRound = (chain) => [
  ["work", "make", `${chain}/make`],
  ["judge", "start", `${chain}/part`],
  ["work", "inside", `${chain}/part`],
  ["work", "show", `${chain}/foreman`],
];

await test("tasks begun before workers shared a window go on in the sessions they had", async (t) => {
  const { home } = await oldHome();
  const wired = wiring(always);
  const { api, human } = await boot(t, wired, home);
  assert.equal((await api.read("ended")).status, "completed");
  assert.equal((await api.read("waiting")).status, "waiting");
  // The turn that was open is made again, with the effect ID and the session it had.
  await until(api, "pending");
  assert.equal(wired.calls[0]?.effect, "pending.1");
  assert.deepEqual(sessionsOf(wired, "pending"), oldRound("pending"));
  await reply(api, human, "waiting", "redo");
  await reply(api, human, "waiting", "go");
  const judged = ["judge", "show", "waiting/foreman"];
  assert.deepEqual(sessionsOf(wired, "waiting"), [judged, ...oldRound("waiting"), judged, judged]);
  assert.equal((await api.read("waiting")).status, "completed");
});

await test("a chain begun before workers shared a window keeps its sessions, and a new task of the home shares", async (t) => {
  const { root, home } = await oldHome();
  const wired = wiring(always);
  Object.assign(wired.turn, { folders: true });
  let { api, human } = await boot(t, wired, home);
  const dir = await factory(root, flow(TESTED));
  let from = "ended";
  for (const key of ["second", "third"]) {
    const { id } = await api.send({ ...start(dir, key), from });
    const events = await until(api, id);
    assert.equal(events[0]?.data.contextWindow, "stage");
    assert.deepEqual(sessionsOf(wired, id), oldRound("ended"));
    await api.close();
    ({ api, human } = await boot(t, wired, home));
    await reply(api, human, id, "go");
    assert.deepEqual(sessionsOf(wired, id).at(-1), ["judge", "show", "ended/foreman"]);
    from = id;
  }
  // A leaf that asks for its own window or folder has it there too, named as every leaf was.
  for (const extension of [OWN, FOLDER]) {
    const own = await factory(root, flow(extension, extension));
    const asked = await api.send({ ...start(own, extension), from });
    await until(api, asked.id);
    assert.deepEqual(sessionsOf(wired, asked.id)[2], ["work", "inside", "ended/inside"]);
  }
  const fresh = await api.send(start(dir, "fresh"));
  await until(api, fresh.id);
  await waitFor(() => sessionsOf(wired, fresh.id).length === 4);
  assert.deepEqual(
    [...new Set(sessionsOf(wired, fresh.id).map(([, , session]) => session))],
    [`${fresh.id}/worker/maker`, `${fresh.id}/worker/lead`],
  );
});
