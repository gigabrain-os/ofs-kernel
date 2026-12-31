// A folder for every task, and one of its own for a leaf (API.md, DECISIONS.md 22): when a task
// without repositories has a directory, and which calls are told that a leaf works in another.
// A task without repositories under pause: pause.test.mjs. A journal from before: format.test.mjs.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { compile } from "../src/ofs/index.mjs";
import {
  EXTENSION,
  FACTORIES,
  factory,
  refusal,
  scratch,
  soon,
  start,
  turns,
  until,
  wiring,
} from "./support.mjs";

// The maker leads the part and works in it, so its judge calls lie beside its own work.
/** @param {string} [extension] What the leaf inside says. @returns {string} */
const flow = (extension = "{folder: own, before: notes, check: sound}") => `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
  start: {to: part}
  stages:
    part:
      worker: maker
      start: {to: [{stage: plan, when: Always.}]}
      stages:
        plan: {worker: maker, prompt: Plan it., ${EXTENSION}: {before: notes, check: sound}, to: inside}
        inside:
          worker: maker
          prompt: Do it.
          ${EXTENSION}: ${extension}
          gates:
            review: {prompt: Good?, outputs: go | redo}
          to:
            - {stage: plan, when: The reviewer answered redo.}
            - {stage: end, when: The reviewer answered go.}
      to: end
`;
const INSIDE = `factory.yaml.blueprint.stages.part.stages.inside.${EXTENSION}`;
// What a function may carry that is not true.
const NOT_TRUE = [undefined, false, 1, "true"];

// Functions as support.mjs wires them, whose turn heeds folder and whose workspace function says
// `bare`. The calls that `holds` picks hang.
/** @param {{ bare?: unknown, folders?: unknown, holds?: (x: JsonObject) => boolean }} [given] */
function wire(given) {
  const { bare, folders, holds } = { bare: true, folders: true, holds: () => false, ...given };
  const wired = wiring((x) => (x.prompt === "Always." ? { yes: true } : undefined));
  /** @type {AbortSignal[]} */
  const held = [];
  /** @param {TrustedFunction} fn @returns {TrustedFunction} */
  const holding = (fn) =>
    Object.assign(
      /** @type {TrustedFunction} */ (
        (input, signal, report) => {
          const answer = fn(input, signal, report);
          if (!holds(input)) return answer;
          held.push(signal);
          return new Promise(() => {});
        }
      ),
      { version: fn.version },
    );
  const { calls, turn, checks, before, workspace } = wired;
  assert.ok(checks.sound && before?.notes && workspace);
  return {
    calls,
    held,
    turn: Object.assign(holding(turn), { folders }),
    checks: { sound: holding(checks.sound) },
    before: { notes: holding(before.notes) },
    workspace: Object.assign(holding(workspace), { bare }),
  };
}

/** @param {JsonObject[]} calls */
const spacesOf = (calls) => calls.filter((call) => "repositories" in call);

/** @param {import("node:test").TestContext} t @param {string} home @param {Wiring} wired */
async function boot(t, home, wired) {
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  return { api, human };
}

// Answer the open gate of a task, and return the events up to its next gate or its end.
/** @param {{ api: Api, human: object }} host @param {string} id @param {string} text */
async function reply({ api, human }, id, text) {
  const { gate, seq } = await api.read(id);
  await api.send({ kind: "answer", key: `${gate?.id}`, id, gate: gate?.id, text }, human);
  return until(api, id, seq);
}

/** @param {string} home @returns {number[]} The rows of each table of a closed home. */
function rows(home) {
  const db = new DatabaseSync(join(home, "journal.db"), { readOnly: true });
  try {
    return ["compilations", "tasks", "commands", "events"].map((table) =>
      Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n),
    );
  } finally {
    db.close();
  }
}

/** @param {string} path @param {FaultCode} [code] */
const refusedAt = (path, code = "unsupported") => {
  /** @param {unknown} error */
  return (error) => {
    assert.equal(Object(error).path, path, String(error));
    return refusal(code)(error);
  };
};

await test("a workspace function whose .bare is not true is called zero times without repositories", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.gated);
  for (const [index, bare] of NOT_TRUE.entries()) {
    const wired = wire({ bare });
    const host = await boot(t, join(root, `home-${index}`), wired);
    const { id } = await host.api.send(start(dir));
    const events = [...(await until(host.api, id)), ...(await reply(host, id, "go"))];
    assert.equal(events.at(-1)?.type, "completed");
    assert.equal(spacesOf(wired.calls).length, 0, `.bare ${String(bare)}`);
    assert.deepEqual(
      wired.calls.map((call) => [call.kind, call.dir]),
      [
        ["work", null],
        ["judge", null],
        ["judge", null],
      ],
    );
    assert.ok(!("dir" in (await host.api.read(id))));
  }
});

for (const later of [true, undefined]) {
  const other = later ? "" : ", also by a host whose function no longer carries .bare";
  await test(`with .bare a task without repositories is asked for a directory, again after a restart${other}`, async (t) => {
    const root = await scratch();
    const home = join(root, "home");
    const dir = await factory(root, FACTORIES.gated);
    const first = wire({ holds: (x) => "repositories" in x });
    const { api } = await boot(t, home, first);
    const { id } = await api.send(start(dir));
    await soon(() => first.held.length === 1, "the call hangs");
    await api.close();

    const second = wire({ bare: later });
    let host = await boot(t, home, second);
    const events = await until(host.api, id);
    const asked = { effect: `${id}.1`, task: id, request: "do it" };
    const space = { ...asked, repositories: [], workspace: null, from: null };
    assert.deepEqual([first.calls, spacesOf(second.calls)], [[space], [space]]);
    const { dir: made } = await host.api.read(id);
    assert.ok(made?.endsWith(`space-${id}`));
    assert.deepEqual(
      events.slice(0, 5).map((event) => event.type),
      ["started", "requested", "prepared", "routed", "entered"],
    );
    // Loaded again with its directory: it is asked for no other, and every call has this one.
    await host.api.close();
    host = await boot(t, home, second);
    await reply(host, id, "go");
    assert.equal((await host.api.read(id)).status, "completed");
    assert.equal(spacesOf(second.calls).length, 1);
    assert.deepEqual(
      second.calls.slice(1).map((call) => [call.kind, call.dir]),
      [
        ["work", made],
        ["judge", made],
        ["judge", made],
      ],
    );
    // The plan does not say so: a host without .bare starts the same compilation.
    const plain = await boot(t, join(root, "plain"), wire({ bare: false }));
    const same = await plain.api.send(start(dir));
    const [started] = await until(plain.api, same.id);
    assert.equal(events[0]?.data.plan, started?.data.plan);
  });
}

await test("a workspace call without repositories that rejects or is cancelled ends the task before a turn", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.gated);
  const wired = wire({ holds: (x) => "repositories" in x });
  const { api, human } = await boot(t, join(root, "home"), wired);
  const { id } = await api.send(start(dir));
  await soon(() => wired.held.length === 1, "the call hangs");
  const cancelled = await api.send({ kind: "cancel", key: "stop", id }, human);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(wired.held[0]?.aborted, true);

  const none = Object.assign(async () => Promise.reject(new Error("no room")), {
    version: "1",
    bare: true,
  });
  const full = await boot(t, join(root, "full"), { ...wired, workspace: none });
  const failed = await full.api.send(start(dir));
  assert.equal((await until(full.api, failed.id)).at(-1)?.type, "failed");
  const { error } = await full.api.read(failed.id);
  assert.deepEqual([error?.code, error?.message], ["worker", "no room"]);
  assert.equal(wired.calls.length, 1, "no turn was asked for");
});

await test("another version of workspace, or none, holds a task without repositories until it has its directory", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const wired = wire({ holds: (x) => "repositories" in x && x.request === "hang" });
  const first = await boot(t, home, wired);
  const placed = await first.api.send(start(dir));
  await until(first.api, placed.id);
  const waiting = await first.api.read(placed.id);
  const asking = await first.api.send({ ...start(dir, "open"), request: "hang" });
  await soon(() => wired.held.length === 1, "the call hangs");
  await first.api.close();

  const newer = Object.assign(wire().workspace, { version: "2" });
  for (const [workspace, text] of /** @type {const} */ ([
    [newer, "go"],
    [undefined, "redo"],
  ])) {
    const host = await boot(t, home, { ...wired, workspace });
    const { error } = await host.api.read(asking.id);
    assert.equal(error?.code, "unbound");
    assert.match(error?.message ?? "", /^workspace is pinned at version 1/);
    const now = await host.api.read(placed.id);
    assert.ok(!("error" in now) && now.dir === waiting.dir, "it has its directory");
    if (text === "redo") {
      const again = await host.api.send({ ...start(dir, "again"), from: placed.id });
      await until(host.api, again.id);
      assert.ok(!("dir" in (await host.api.read(again.id))), "a new task has none here");
    } else {
      await reply(host, placed.id, text);
      assert.equal((await host.api.read(placed.id)).status, "completed");
    }
    await host.api.close();
  }
  assert.equal(spacesOf(wired.calls).length, 2);
});

await test(".bare is read when a task starts, and a continuation is asked for a directory of its own", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.gated);
  const wired = wire({ bare: false });
  const host = await boot(t, join(root, "home"), wired);
  const first = await host.api.send(start(dir));
  await until(host.api, first.id);
  Object.assign(wired.workspace, { bare: true });
  await reply(host, first.id, "go");
  assert.equal(spacesOf(wired.calls).length, 0);
  const second = await host.api.send({ ...start(dir, "second"), from: first.id });
  await until(host.api, second.id);
  await reply(host, second.id, "go");
  const third = await host.api.send({ ...start(dir, "third"), from: second.id });
  await until(host.api, third.id);
  const { dir: made } = await host.api.read(second.id);
  assert.deepEqual(
    spacesOf(wired.calls).map((call) => call.from),
    [
      { task: first.id, dir: null },
      { task: second.id, dir: made },
    ],
  );
  // What start says of the repositories is refused where there are none, whatever the function says.
  for (const workspace of [{}, { branch: "main" }]) {
    const wish = { ...start(dir, "wish"), workspace };
    await assert.rejects(host.api.send(wish), refusedAt("workspace", "invalid"));
  }
});

await test("folder reaches the turn, the step and the check of the leaf that says it, on each visit, and no other call", async (t) => {
  const root = await scratch();
  const wired = wire();
  const host = await boot(t, join(root, "home"), wired);
  const { id } = await host.api.send(start(await factory(root, flow())));
  const events = [...(await until(host.api, id)), ...(await reply(host, id, "redo"))];
  events.push(...(await reply(host, id, "go")));
  assert.equal(events.at(-1)?.type, "completed");
  const { dir } = await host.api.read(id);
  const seen = wired.calls.map((call) => {
    const { kind = "prompt" in call ? "?" : "text" in call ? "check" : "before" } = call;
    return [call.stage ?? "workspace", "repositories" in call ? "" : kind, call.folder];
  });
  const [none, own] = [undefined, "own"];
  const round = [
    ["plan", "before", none],
    ["plan", "work", none],
    ["plan", "check", none],
    ["inside", "before", own],
    ["inside", "work", own],
    ["inside", "check", own],
  ];
  const judged = ["inside", "judge", none];
  const begun = [
    ["workspace", "", none],
    ["start", "judge", none],
  ];
  assert.deepEqual(seen, [...begun, ...round, judged, ...round, judged, judged]);
  const others = wired.calls.filter((call) => call.folder === undefined);
  assert.ok(others.every((call) => !("folder" in call)));
  assert.ok(
    wired.calls.slice(1).every((call) => call.dir === dir),
    "dir is the task's everywhere",
  );
  assert.equal(events.filter((event) => event.type === "prepared").length, 1);
  assert.doesNotMatch(JSON.stringify(events), /"folder":/, "no record names it");

  const sessions = wired.calls.filter((call) => "session" in call);
  for (const { stage, kind, session } of sessions) {
    const at = stage === "inside" && kind === "work" ? "inside" : "worker/maker";
    assert.equal(session, `${id}/${at}`, `${String(stage)} ${String(kind)}`);
  }
});

await test("contextWindow beside folder changes no call", async (t) => {
  const root = await scratch();
  /** @param {string} extension */
  const played = async (extension) => {
    const wired = wire();
    const { api } = await boot(t, join(root, `home-${extension.length}`), wired);
    const { id } = await api.send(start(await factory(root, flow(extension))));
    await until(api, id);
    return JSON.parse(JSON.stringify(wired.calls).replaceAll(id, "ID"));
  };
  const alone = await played("{folder: own}");
  assert.equal(alone.at(-1).session, "ID/inside");
  assert.deepEqual(await played("{folder: own, contextWindow: own}"), alone);
});

/** @type {[string, (x: JsonObject) => boolean][]} */
const OPEN = [
  ["step", (x) => x.stage === "inside" && !("kind" in x) && !("text" in x)],
  ["turn", (x) => x.stage === "inside" && x.kind === "work"],
  ["check", (x) => x.stage === "inside" && "text" in x],
];
for (const [name, holds] of OPEN) {
  await test(`the ${name} of a leaf with a folder of its own has an equal input after a restart, also when turn no longer says .folders`, async (t) => {
    const root = await scratch();
    const home = join(root, "home");
    const first = wire({ holds });
    const { api } = await boot(t, home, first);
    const command = start(await factory(root, flow()));
    const { id } = await api.send(command);
    await soon(() => first.held.length === 1, "the call hangs");
    const running = await api.read(id);
    await api.close();

    const second = wire({ folders: false });
    const host = await boot(t, home, second);
    assert.deepEqual(await host.api.send(command), running, "a repeated key is not judged again");
    assert.equal((await until(host.api, id)).at(-1)?.type, "gate.opened");
    const repeated = first.calls.at(-1);
    assert.equal(repeated?.folder, "own");
    assert.deepEqual(second.calls[0], repeated);
  });
}

await test("a leaf with a folder of its own is refused while turn does not say .folders, and nothing is recorded", async (t) => {
  const root = await scratch();
  const dir = await factory(root, flow());
  for (const [index, folders] of NOT_TRUE.entries()) {
    const home = join(root, `home-${index}`);
    const wired = wire({ folders });
    const { api } = await boot(t, home, wired);
    // It is read once, at open.
    Object.assign(wired.turn, { folders: true });
    await assert.rejects(api.send(start(dir)), refusedAt("turn.folders"), String(folders));
    await turns(5);
    await api.close();
    assert.deepEqual(rows(home), [0, 0, 0, 0]);
    assert.deepEqual(wired.calls, []);

    // The key is free, and a host that read true goes by it.
    const host = await boot(t, home, wired);
    Object.assign(wired.turn, { folders: false });
    const { id } = await host.api.send(start(dir));
    assert.equal((await until(host.api, id)).at(-1)?.type, "gate.opened");
  }
});

await test("folder takes own on a leaf and nothing else, and the plan holds it only then", async () => {
  const root = await scratch();
  const planOf = async (/** @type {string} */ extension) =>
    JSON.stringify((await compile(await factory(root, flow(extension)))).plan.stages.inside);
  const [head, rest] = (await planOf("{check: sound}")).split('"check":"sound"');
  assert.doesNotMatch(`${head}${rest}`, /folder/);
  assert.equal(await planOf("{folder: own}"), `${head}"check":null,"folder":"own"${rest}`);
  const all = "{folder: own, contextWindow: own, before: notes, check: sound}";
  const added = '"check":"sound","before":"notes","contextWindow":"own","folder":"own"';
  assert.equal(await planOf(all), `${head}${added}${rest}`);
  for (const value of ["shared", "task", "Own", '""', "", "true", "[own]", "{own: true}"]) {
    await assert.rejects(planOf(`{folder: ${value}}`), refusedAt(INSIDE), value);
  }
  const at = "      start: {to: [";
  const scope = flow().replace(at, `      ${EXTENSION}: {folder: own}\n${at}`);
  const path = `factory.yaml.blueprint.stages.part.${EXTENSION}`;
  await assert.rejects(factory(root, scope).then(compile), refusedAt(path));
});
