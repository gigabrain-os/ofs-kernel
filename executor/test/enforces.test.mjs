// Worker settings through the host (PROFILE.md "Worker settings", DECISIONS.md 12): turn says
// what it enforces, a start that needs more is refused before anything is recorded, and every
// turn call carries the settings of its worker as they were when the task started.
import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { factory, refusal, scratch, start, turns, until, waitFor, wiring } from "./support.mjs";

const NONE = {
  harness: null,
  runner: null,
  secrets: [],
  mcpServers: {},
  hooks: [],
  networkPolicy: null,
};

// A foreman lead who judges the review and a worker maker who does the work; redo goes round.
/** @param {string} root @param {string} defaults @returns {string} */
function tree(root, defaults) {
  return `schemaVersion: "0.2.0"
name: sample
repositories: []
${root}workerDefaults: ${defaults}
blueprint:
  worker: lead
  start: {to: make}
  stages:
    make:
      worker: maker
      prompt: Make it.
      gates:
        review: {prompt: Good?, outputs: go | redo}
      to:
        - {stage: make, when: The reviewer answered redo.}
        - {stage: end, when: The reviewer answered go.}
`;
}

const LEAD = "---\nworkerRole: foreman\n---\nLead.\n";
const PLAIN = { lead: LEAD, maker: "---\n---\nMake.\n" };

/** @param {Wired} wired @param {unknown} enforces @returns {Wired} */
function enforcing(wired, enforces) {
  Object.assign(wired.turn, { enforces });
  return wired;
}

/** @param {string} home @returns {number} How many rows the journal holds, of every kind. */
function rows(home) {
  const db = new DatabaseSync(join(home, "journal.db"));
  const tables = ["compilations", "tasks", "commands", "events"];
  const count = tables.map((table) => `(SELECT count(*) FROM ${table})`).join(" + ");
  try {
    return Number(db.prepare(`SELECT ${count} AS n`).get()?.n);
  } finally {
    db.close();
  }
}

// For each name: a factory in which maker needs that setting and no other, the declarations
// written as a factory holds them.
/** @type {[string, string, string, Record<string, string>][]} */
const NEEDS = [
  [
    "harness",
    "",
    "{model: m}",
    { ...PLAIN, maker: "---\nharness: {type: cli, model: hm}\n---\nMake.\n" },
  ],
  ["runner", "", "{model: m}", { ...PLAIN, maker: "---\nrunner: box\n---\nMake.\n" }],
  ["secrets", "", "{model: m}", { ...PLAIN, maker: "---\nsecrets: [TOKEN]\n---\nMake.\n" }],
  [
    "mcpServers",
    "",
    "{model: m}",
    { ...PLAIN, maker: "---\nmcpServers: {files: {command: serve}}\n---\nMake.\n" },
  ],
  [
    "hooks",
    "",
    "{model: m}",
    { ...PLAIN, maker: "---\nhooks: [{format: cursor, path: /hooks}]\n---\nMake.\n" },
  ],
  ["networkPolicy", "", "{model: m}", { ...PLAIN, maker: "---\nnetworkPolicy: {}\n---\nMake.\n" }],
];

for (const [name, root, defaults, workers] of NEEDS) {
  await test(`a start that needs ${name} is refused unless turn enforces it`, async (t) => {
    const base = await scratch(t);
    const dir = await factory(base, tree(root, defaults), workers);
    await mkdir(join(dir, "runners"));
    await writeFile(join(dir, "runners", "box.yaml"), "image: small\n");
    // Every other name is enforced, so only the one under test can be what is missing.
    const others = NEEDS.map(([other]) => other).filter((other) => other !== name);
    const without = enforcing(wiring(), others);
    const home = join(base, "home");
    const first = await open({ ...without, home, human: {} });
    await assert.rejects(first.send(start(dir)), (error) => {
      assert.match(String(error), new RegExp(`worker maker needs ${name},`));
      return refusal("unsupported")(error);
    });
    await turns(3);
    await first.close();
    assert.deepEqual([rows(home), without.calls], [0, []], "nothing recorded, no function called");
    const wired = enforcing(wiring(), [name]);
    const api = await open({ ...wired, home, human: {} });
    t.after(() => api.close());
    const events = await until(api, (await api.send(start(dir))).id);
    assert.equal(events.at(-1)?.type, "gate.opened");
  });
}

await test("a root setting needs enforcing for every worker the blueprint names, the scope worker first", async (t) => {
  const base = await scratch(t);
  const workers = {
    lead: "---\nworkerRole: foreman\nnetworkPolicy: {}\nsecrets: [A]\n---\nLead.\n",
    maker: "---\nharness: {type: cli, model: hm}\n---\nMake.\n",
  };
  const dir = await factory(
    base,
    tree("mcpServers: {files: {command: serve}}\n", "{model: m}"),
    workers,
  );
  // What is refused first, by the worker order of the blueprint and then by the order of names.
  /** @type {[string[], string][]} */
  const steps = [
    [[], "worker lead needs secrets,"],
    [["harness", "hooks", "runner"], "worker lead needs secrets,"],
    [["secrets"], "worker lead needs mcpServers,"],
    [["secrets", "mcpServers"], "worker lead needs networkPolicy,"],
    [["networkPolicy", "mcpServers", "secrets"], "worker maker needs harness,"],
  ];
  for (const [enforces, message] of steps) {
    const api = await open({
      ...enforcing(wiring(), enforces),
      home: join(base, `home-${enforces.length}-${enforces[0]}`),
      human: {},
    });
    await assert.rejects(api.send(start(dir)), (error) => {
      assert.ok(String(error).includes(message), String(error));
      return refusal("unsupported")(error);
    });
    await api.close();
  }
});

await test("a worker the blueprint does not name needs nothing, and a factory without settings starts with any turn", async (t) => {
  const base = await scratch(t);
  const workers = { ...PLAIN, spare: "---\nsecrets: [X]\nnetworkPolicy: {}\n---\nSpare.\n" };
  const dir = await factory(base, tree("", "{model: m}"), workers);
  const wired = wiring();
  const api = await open({ ...wired, home: join(base, "home"), human: {} });
  t.after(() => api.close());
  await until(api, (await api.send(start(dir))).id);
  assert.deepEqual(
    wired.calls.map((call) => call.settings),
    [NONE],
  );
});

await test(".enforces is missing, or an array of distinct known names; anything else fails open", async (t) => {
  const base = await scratch(t);
  const needy = await factory(base, tree("secrets: [A]\n", "{model: m}"), PLAIN);
  let homes = 0;
  /** @param {unknown} enforces */
  const opened = (enforces) => {
    const wired = enforces === "missing" ? wiring() : enforcing(wiring(), enforces);
    return open({ ...wired, home: join(base, `home-${homes++}`), human: {} });
  };
  // Missing and [] enforce nothing: the start that needs secrets is refused.
  for (const none of ["missing", undefined, []]) {
    const api = await opened(none);
    await assert.rejects(api.send(start(needy)), refusal("unsupported"));
    await api.close();
  }
  const all = ["harness", "runner", "secrets", "mcpServers", "hooks", "networkPolicy"];
  for (const good of [["secrets"], all, all.toReversed()]) {
    const api = await opened(good);
    await until(api, (await api.send(start(needy))).id);
    await api.close();
  }
  const bad = [
    null,
    "secrets",
    { 0: "secrets", length: 1 },
    new Set(["secrets"]),
    ["secrets", "secrets"],
    ["secrets", "skills"],
    ["Secrets"],
    ["secrets", 7],
    [["secrets"]],
    [null],
  ];
  for (const enforces of bad) {
    await assert.rejects(opened(enforces), (error) => {
      assert.match(String(error), /turn\.enforces lists distinct names/, JSON.stringify(enforces));
      assert.equal(Object(error).path, "turn.enforces");
      return refusal("invalid")(error);
    });
  }
});

await test(".enforces is copied once at open", async (t) => {
  const base = await scratch(t);
  const needy = await factory(base, tree("secrets: [A]\n", "{model: m}"), PLAIN);
  const list = ["secrets"];
  const wired = enforcing(wiring(), list);
  const api = await open({ ...wired, home: join(base, "home"), human: {} });
  t.after(() => api.close());
  // Neither emptying the array nor replacing the property changes what this open host holds.
  list.length = 0;
  await until(api, (await api.send(start(needy, "one"))).id);
  Object.assign(wired.turn, { enforces: [] });
  await until(api, (await api.send(start(needy, "two"))).id);
  const other = enforcing(wiring(), []);
  const refusing = await open({ ...other, home: join(base, "other"), human: {} });
  t.after(() => refusing.close());
  Object.assign(other.turn, { enforces: ["secrets"] });
  await assert.rejects(refusing.send(start(needy)), refusal("unsupported"));
});

await test("a start whose host closed while its factory compiled is refused as closed, whatever it compiled to", async (t) => {
  const base = await scratch(t);
  const needy = await factory(base, tree("secrets: [A]\n", "{model: m}"), PLAIN);
  const unbound = await factory(
    base,
    tree("", "{model: m}").replace("[]", "[{owner: a, name: b}]"),
    PLAIN,
  );
  for (const dir of [needy, unbound]) {
    const api = await open({
      ...wiring(),
      workspace: undefined,
      home: join(dir, "home"),
      human: {},
    });
    // send runs as far as the first file read of the compiler; the host closes before it resumes.
    const sending = api.send(start(dir));
    const closing = api.close();
    await assert.rejects(sending, refusal("conflict"));
    await closing;
  }
});

await test("a repeated key after the settings were edited returns the old task", async (t) => {
  const base = await scratch(t);
  const dir = await factory(base, tree("", "{model: m}"), PLAIN);
  const wired = wiring();
  const api = await open({ ...wired, home: join(base, "home"), human: {} });
  t.after(() => api.close());
  const { id } = await api.send(start(dir));
  await until(api, id);
  // As a new start this factory would now be refused: turn enforces nothing.
  await writeFile(join(dir, "factory.yaml"), tree("secrets: [A]\n", "{model: m}"));
  assert.equal((await api.send(start(dir))).id, id);
  await assert.rejects(api.send(start(dir, "new")), refusal("unsupported"));
  assert.deepEqual(
    wired.calls.map((call) => call.settings),
    [NONE],
  );
});

await test("a turn that rejects a value it cannot honor fails the task, and nothing is dispatched again", async (t) => {
  const base = await scratch(t);
  const workers = { ...PLAIN, maker: "---\nharness: {type: unheard, model: hm}\n---\nMake.\n" };
  const dir = await factory(base, tree("", "{model: m}"), workers);
  /** @type {string[]} */
  const agents = [];
  // The function knows harnesses as a kind, and decides on each call whether it runs this one.
  const wired = enforcing(
    wiring((x) => {
      const { harness } = Object(x).settings;
      if (harness?.type === "unheard") throw new Error("this function runs no unheard harness");
      agents.push(x.effect);
      return undefined;
    }),
    ["harness"],
  );
  const home = join(base, "home");
  const first = await open({ ...wired, home, human: {} });
  const { id } = await first.send(start(dir));
  const events = await until(first, id);
  assert.equal(events.at(-1)?.type, "failed");
  const { status, error } = await first.read(id);
  assert.deepEqual([status, error?.code], ["failed", "worker"]);
  assert.match(error?.message ?? "", /this function runs no unheard harness/);
  await first.close();
  const calls = wired.calls.length;
  const api = await open({ ...wired, home, human: {} });
  t.after(() => api.close());
  await turns(5);
  assert.deepEqual(
    [wired.calls.length, agents],
    [calls, []],
    "no call after the restart, no agent",
  );
  assert.equal((await api.read(id)).status, "failed");
});

await test("every turn call carries the settings of its worker: work and judge, visit after visit, after a restart and after an edit", async (t) => {
  const base = await scratch(t);
  const root = "secrets: [A]\nnetworkPolicy: {allowedHosts: [example.com]}\n";
  const workers = {
    lead: "---\nworkerRole: foreman\nmcpServers: {files: {command: serve}}\n---\nLead.\n",
    maker:
      "---\nharness: {type: cli, model: hm, x-tier: fast}\nsecrets: [B, B]\nnetworkPolicy: {}\n---\nMake.\n",
  };
  const dir = await factory(
    base,
    tree(root, "{model: m, hooks: [{format: cursor, path: /a}]}"),
    workers,
  );
  // What each worker has, written out by hand.
  const lead = {
    harness: null,
    runner: null,
    secrets: ["A"],
    mcpServers: { files: { command: "serve" } },
    hooks: [{ format: "cursor", path: "/a" }],
    networkPolicy: { allowedHosts: ["example.com"] },
  };
  const maker = {
    harness: { type: "cli", model: "hm", reasoningLevel: null, auth: null, "x-tier": "fast" },
    runner: null,
    secrets: ["B", "B"],
    mcpServers: {},
    hooks: [{ format: "cursor", path: "/a" }],
    networkPolicy: {},
  };
  const all = ["harness", "secrets", "mcpServers", "hooks", "networkPolicy"];
  // The second visit's work hangs the first time it is called, so a restart repeats that call.
  let hang = true;
  const wired = enforcing(
    wiring((x) => (x.kind === "work" && x.visit === 2 && hang ? new Promise(() => {}) : undefined)),
    all,
  );
  const home = join(base, "home");
  const human = {};
  const first = await open({ ...wired, home, human });
  const { id } = await first.send(start(dir));
  const [birth] = await until(first, id);
  const { gate } = await first.read(id);
  await first.send({ kind: "answer", key: "redo", id, gate: gate?.id, text: "redo" }, human);
  await waitFor(() => wired.calls.some((call) => call.kind === "work" && call.visit === 2));
  const { seq } = await first.read(id);
  await first.close();
  // The factory changes while the host is down; the task keeps what it started with.
  await writeFile(join(dir, "factory.yaml"), tree("secrets: [NEW]\n", "{model: m2}"));
  hang = false;
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  await until(api, id, seq);
  const again = await api.read(id);
  await api.send({ kind: "answer", key: "go", id, gate: again.gate?.id, text: "go" }, human);
  await until(api, id, again.seq);
  assert.equal((await api.read(id)).status, "completed");
  const seen = wired.calls.map(({ kind, worker, visit, model, settings }) => {
    return { kind, worker, visit, model, settings };
  });
  assert.deepEqual(seen, [
    { kind: "work", worker: "maker", visit: 1, model: "hm", settings: maker },
    { kind: "judge", worker: "lead", visit: 1, model: "m", settings: lead },
    { kind: "work", worker: "maker", visit: 2, model: "hm", settings: maker },
    { kind: "work", worker: "maker", visit: 2, model: "hm", settings: maker },
    { kind: "judge", worker: "lead", visit: 2, model: "m", settings: lead },
    { kind: "judge", worker: "lead", visit: 2, model: "m", settings: lead },
  ]);
  assert.deepEqual(
    wired.calls[3],
    wired.calls[2],
    "the call repeated after the restart is the same",
  );
  // The old task kept its plan hash; a new start compiles the edited files to another one.
  const [reborn] = await until(api, id);
  assert.deepEqual(reborn, birth);
  const next = await api.send(start(dir, "next"));
  const [other] = await until(api, next.id);
  assert.notEqual(other?.data.plan, birth?.data.plan);
  const after = await api.read(next.id);
  await api.send(
    { kind: "answer", key: "go 2", id: next.id, gate: after.gate?.id, text: "go" },
    human,
  );
  await until(api, next.id, after.seq);
  const fresh = wired.calls.filter((call) => call.task === next.id);
  assert.deepEqual(
    fresh.map(({ kind, worker, model, settings }) => ({ kind, worker, model, settings })),
    [
      { kind: "work", worker: "maker", model: "hm", settings: { ...maker, hooks: [] } },
      {
        kind: "judge",
        worker: "lead",
        model: "m2",
        settings: {
          harness: null,
          runner: null,
          secrets: ["NEW"],
          mcpServers: { files: { command: "serve" } },
          hooks: [],
          networkPolicy: null,
        },
      },
      {
        kind: "judge",
        worker: "lead",
        model: "m2",
        settings: {
          harness: null,
          runner: null,
          secrets: ["NEW"],
          mcpServers: { files: { command: "serve" } },
          hooks: [],
          networkPolicy: null,
        },
      },
    ],
  );
  // No event carries a setting.
  const text = JSON.stringify(await until(api, id));
  assert.ok(!text.includes("example.com") && !text.includes("serve"));
});
