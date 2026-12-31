// pause and resume (API.md, DECISIONS.md 18): one task stands still wherever it is and goes on as
// if nothing had happened. A call that hangs is a promise the test holds.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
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

const HEAD = `schemaVersion: "0.2.0"\nname: sample\nworkerDefaults: {model: local}\n`;
// One call of each kind, in the order of PLACES.
const WHOLE = `${HEAD}repositories: [{owner: acme, name: tools}]
blueprint:
  worker: lead
  start: {to: [{stage: make, when: It is new.}]}
  stages:
    make: {worker: maker, prompt: Make it., ${EXTENSION}: {before: notes, after: sound}, to: [{stage: end, when: It is done.}]}
`;
const PLACES = [
  "a workspace",
  "a judge at the start",
  "a step before the worker",
  "a work turn",
  "a step after the worker",
  "a judge on an edge",
];

/** @param {string} gates @param {string} to @returns {string} */
const gatedBy = (gates, to) => `${HEAD}repositories: []
blueprint:
  worker: lead
  start: {to: draft}
  stages:
    draft: {worker: lead, prompt: Draft it., gates: {${gates}}, to: ${to}}
`;
const FIRST = "first: {prompt: Good?, outputs: go}";

/** @param {string} kind @param {string} id @param {string} key @param {JsonObject} [more] */
const send = (kind, id, key, more = {}) => ({ kind, id, key, ...more });

// Functions of which each call `holds` picks hangs until the test settles it. Every other one
// answers: work with its stage and visit, a judge with yes.
/** @param {(input: TrustedInput, nth: number) => boolean} holds */
function holding(holds) {
  /** @type {HeldCall[]} */
  const held = [];
  /** @type {JsonObject[]} */
  const calls = [];
  /** @param {(input: TrustedInput) => unknown} answer @returns {TrustedFunction} */
  const bind = (answer) => {
    /** @param {JsonObject} input @param {AbortSignal} signal @param {Report} report */
    const fn = (input, signal, report) => {
      calls.push(input);
      const x = /** @type {TrustedInput} */ (input);
      if (!holds(x, calls.length)) return Promise.resolve(answer(x));
      return new Promise((resolve) => {
        held.push({ signal, report, settle: () => resolve(answer(x)) });
      });
    };
    return Object.assign(fn, { version: "1" });
  };
  const wired = {
    turn: bind((x) => (x.kind === "work" ? { text: `${x.stage} ${x.visit}` } : { yes: true })),
    before: { notes: bind((x) => ({ text: `notes ${x.visit}` })) },
    after: { sound: bind((x) => ({ text: `sound ${x.visit}` })) },
    workspace: bind((x) => ({ dir: `/space/${x.task}` })),
  };
  return { wired, calls, held };
}

/** @param {HeldCall[]} held @param {number} [index] @returns {HeldCall} */
function at(held, index = 0) {
  const call = held[index];
  assert.ok(call, `call ${index} hangs`);
  return call;
}

// A home and the way to open it again: the host before is closed, and the human object is new.
/** @param {import("node:test").TestContext} t @param {Wiring} wired @param {string} [yaml] */
async function boot(t, wired, yaml = WHOLE) {
  const root = await scratch();
  const home = join(root, "home");
  const dir = await factory(root, yaml);
  /** @param {Wiring} [given] */
  const host = async (given = wired) => {
    const human = {};
    const api = await open({ ...given, home, human });
    t.after(() => api.close());
    return { api, human };
  };
  return { home, dir, root, host, ...(await host()) };
}

// The committed events of a task from after `after` to its last one now.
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

/** @param {FeedItem[]} events */
const types = (events) => events.map((event) => event.type);

// What two runs of one factory have in common: all but pauses, IDs, places in the record and time.
/** @param {TaskEvent[]} events @param {string} id @returns {unknown[]} */
function story(events, id) {
  const kept = events.filter((event) => !["paused", "resumed"].includes(event.type));
  return kept.map(({ type, data: { at: _at, elapsed: _elapsed, ...data } }) => {
    return [type, JSON.parse(JSON.stringify(data).replaceAll(id, "ID"))];
  });
}

/** @param {string} home @returns {Record<string, number>} How many rows each table of a closed home has. */
function rows(home) {
  const db = new DatabaseSync(join(home, "journal.db"), { readOnly: true });
  try {
    const tables = ["compilations", "tasks", "commands", "events"];
    const count = tables.map((name) => {
      return [name, Number(db.prepare(`SELECT count(*) AS n FROM ${name}`).get()?.n)];
    });
    return Object.fromEntries(count);
  } finally {
    db.close();
  }
}

for (const [index, place] of PLACES.entries()) {
  for (const restart of [false, true]) {
    const when = restart ? ", with a restart while paused" : "";
    await test(`${place} is aborted by a pause and made again on resume${when}`, async (t) => {
      const { wired, calls, held } = holding((_, nth) => nth === index + 1);
      const first = await boot(t, wired);
      let { api, human } = first;
      const { id } = await api.send(start(first.dir));
      await soon(() => held.length === 1, "the call was made");
      const running = await api.read(id);
      assert.equal(at(held).signal.aborted, false);
      const live = api.watch(id, running.seq);
      const next = live.next();
      const paused = await api.send(send("pause", id, "p", { by: "user:ana" }), human);
      assert.deepEqual(paused, { ...running, seq: running.seq + 1, paused: true });
      assert.equal(at(held).signal.aborted, true, "the signal is aborted with the commit");
      at(held).report({ note: "late" });
      at(held).settle();
      await turns(5);
      assert.deepEqual(await api.read(id), paused, "a late result changes nothing");
      if (restart) {
        await api.close();
        ({ api, human } = await first.host());
        await turns(5);
        assert.deepEqual(await api.read(id), paused, "the pause outlasts the host");
      }
      assert.equal(calls.length, index + 1, "nothing is called while it is paused");

      const { paused: _paused, ...going } = paused;
      const resumed = await api.send(send("resume", id, "r"), human);
      assert.deepEqual(resumed, { ...going, seq: paused.seq + 1 });
      const events = await until(api, id);
      assert.equal(events.at(-1)?.type, "completed");
      assert.deepEqual(calls[index + 1], calls[index], "the same effect ID and an equal input");
      assert.equal(calls.length, PLACES.length + 1, "one call more than a task without a pause");
      assert.deepEqual(types(events.slice(running.seq, running.seq + 2)), ["paused", "resumed"]);
      const [on, off] = events.slice(running.seq, running.seq + 2);
      assert.deepEqual([on?.data.by, off?.data.by], ["user:ana", null]);
      const seen = [(await next).value];
      for await (const item of live) seen.push(item);
      const received = restart ? events.slice(running.seq, paused.seq) : events.slice(running.seq);
      assert.deepEqual(seen, received, "a live watcher gets the events and no late report");

      const plain = await api.send(start(first.dir, "plain"));
      assert.deepEqual(story(events, id), story(await until(api, plain.id), plain.id));
    });
  }
}

for (const bare of [true, false]) {
  for (const restart of [false, true]) {
    const what = bare ? "is asked for a directory again" : "never asks for one";
    const when = restart ? ", with a restart while paused" : "";
    await test(`a task without repositories paused in its first call ${what} on resume${when}`, async (t) => {
      const { wired, calls, held } = holding((_, nth) => nth === 1);
      Object.assign(wired.workspace, { bare });
      const first = await boot(t, wired, FACTORIES.gated);
      let { api, human } = first;
      const { id } = await api.send(start(first.dir));
      await soon(() => held.length === 1, "the first call hangs");
      const paused = await api.send(send("pause", id, "p"), human);
      assert.equal(at(held).signal.aborted, true);
      at(held).settle();
      if (restart) {
        await api.close();
        ({ api, human } = await first.host());
      }
      await turns(5);
      assert.deepEqual([await api.read(id), calls.length], [paused, 1]);
      await api.send(send("resume", id, "r"), human);
      await until(api, id);
      const spaces = calls.filter((call) => "repositories" in call);
      assert.equal(spaces.length, bare ? 2 : 0);
      assert.equal(calls.length, bare ? 3 : 2);
      assert.deepEqual(calls[1], calls[0], "the same effect ID and an equal input");
      assert.equal(calls.at(-1)?.dir, bare ? `/space/${id}` : null);
    });
  }
}

await test("a resumed task waits for the aborted call to settle, then makes one call", async (t) => {
  const { wired, calls, held } = holding((x) => x.kind === "work");
  const { api, human, dir } = await boot(t, wired, FACTORIES.gated);
  const { id } = await api.send(start(dir));
  await soon(() => held.length === 1, "the call was made");
  for (const round of [1, 2, 3]) {
    await api.send(send("pause", id, `p${round}`), human);
    await api.send(send("resume", id, `r${round}`), human);
    await turns(5);
    assert.equal(calls.length, 1, "the function still works on the first call");
  }
  at(held).settle();
  await turns(5);
  assert.equal(calls.length, 2, "one call, however often it was paused");
  assert.equal(at(held, 1).signal.aborted, false);

  // Settled while paused: the call waits for the resume.
  await api.send(send("pause", id, "p4"), human);
  await api.send(send("resume", id, "r4"), human);
  await api.send(send("pause", id, "p5"), human);
  at(held, 1).settle();
  await turns(5);
  assert.equal(calls.length, 2);
  await api.send(send("resume", id, "r5"), human);
  await turns(5);
  assert.equal(calls.length, 3);
  at(held, 2).settle();
  await until(api, id);
  assert.deepEqual([calls[1], calls[2]], [calls[0], calls[0]]);
  assert.equal((await recorded(api, id)).filter((e) => e.type === "requested").length, 1);
});

await test("a result the pause overtook is dropped, and the call is made again", async (t) => {
  const { wired, calls, held } = holding((_, nth) => nth === 1);
  const { api, human, dir } = await boot(t, wired, FACTORIES.gated);
  const { id } = await api.send(start(dir));
  await soon(() => held.length === 1, "the call was made");
  at(held).settle();
  const paused = await api.send(send("pause", id, "p"), human);
  await turns(5);
  assert.deepEqual(await api.read(id), paused);
  await api.send(send("resume", id, "r"), human);
  assert.equal((await until(api, id)).at(-1)?.type, "gate.opened");
  assert.deepEqual(calls, [calls[0], calls[0]]);
});

await test("a task cancelled while its aborted call still runs makes no other call", async (t) => {
  const { wired, calls, held } = holding(() => true);
  const { api, human, dir } = await boot(t, wired, FACTORIES.gated);
  for (const [index, resumed] of [true, false].entries()) {
    const { id } = await api.send(start(dir, `start${index}`));
    await soon(() => held.length === index + 1, "the call was made");
    await api.send(send("pause", id, `p${index}`), human);
    if (resumed) await api.send(send("resume", id, `r${index}`), human);
    const cancelled = await api.send(send("cancel", id, `c${index}`), human);
    assert.equal(cancelled.status, "cancelled");
    assert.ok(!("paused" in cancelled), "a cancelled task is not paused");
    at(held, index).settle();
    await turns(5);
    assert.equal(calls.length, index + 1);
    assert.deepEqual(await api.read(id), cancelled);
  }
});

await test("another task completes while the first is paused", async (t) => {
  const { wired, calls, held } = holding((_, nth) => nth === 1);
  const { api, human, dir } = await boot(t, wired);
  const { id } = await api.send(start(dir));
  await soon(() => held.length === 1, "the call was made");
  const paused = await api.send(send("pause", id, "p"), human);
  at(held).settle();
  const other = await api.send(start(dir, "other"));
  assert.equal((await until(api, other.id)).at(-1)?.type, "completed");
  assert.deepEqual(await api.read(id), paused);
  assert.equal(calls.filter((call) => call.task === id).length, 1);
});

await test("a task paused in the moment its call is due is not called", async (t) => {
  const { wired, calls } = holding(() => true);
  const first = await boot(t, wired, FACTORIES.gated);
  const ids = [await first.api.send(start(first.dir)), await first.api.send(start(first.dir, "b"))];
  await soon(() => calls.length === 2, "the call was made");
  await first.api.close();
  // Open dispatches both in one go, and the function called for one of them pauses the other.
  /** @type {string[]} */
  const called = [];
  /** @type {Promise<Snapshot>[]} */
  const sent = [];
  const turn = Object.assign(
    /** @param {JsonObject} input */
    (input) => {
      called.push(String(input.task));
      const other = ids.find(({ id }) => id !== input.task)?.id ?? "";
      sent.push(host.api.send(send("pause", other, "p"), host.human));
      return new Promise(() => {});
    },
    { version: "1" },
  );
  const host = await first.host({ ...wired, turn });
  await soon(() => sent.length > 0, "the call was made");
  assert.equal((await sent[0])?.paused, true);
  await turns(5);
  assert.equal(called.length, 1);
});

// What the answer leads to at each kind of gate, up to where the task stops again.
/** @type {{ name: string, yaml: string, until?: string, leads: string[] }[]} */
const GATES = [
  {
    name: "an edge without a condition to end",
    yaml: gatedBy(FIRST, "end"),
    leads: ["routed", "completed"],
  },
  {
    name: "a second gate",
    yaml: gatedBy(`${FIRST}, second: {prompt: Sure?, outputs: go}`, "end"),
    leads: ["gate.opened"],
  },
  {
    name: "a second gate with a condition",
    yaml: gatedBy(`${FIRST}, second: {prompt: Sure?, when: It is big., outputs: go}`, "end"),
    leads: ["requested", "returned", "gate.opened"],
  },
  {
    name: "an until the answer fulfils",
    yaml: FACTORIES.gated,
    until: "draft",
    leads: ["completed"],
  },
  {
    name: "a condition on an edge",
    yaml: gatedBy(FIRST, "[{stage: end, when: It is done.}]"),
    leads: ["requested", "returned", "routed", "completed"],
  },
];
for (const { name, yaml, leads, until: stop } of GATES) {
  for (const restart of [false, true]) {
    const when = restart ? ", with a restart before resume" : "";
    await test(`an answer given while paused waits for resume: ${name}${when}`, async (t) => {
      const { wired, calls } = holding(() => false);
      const first = await boot(t, wired, yaml);
      let { api, human } = first;
      const { id } = await api.send({ ...start(first.dir), ...(stop && { until: stop }) });
      await until(api, id);
      const waiting = await api.read(id);
      const paused = await api.send(send("pause", id, "p"), human);
      assert.deepEqual(paused, { ...waiting, seq: waiting.seq + 1, paused: true });
      const go = { gate: waiting.gate?.id, text: "go", note: "fine" };
      const answered = await api.send(send("answer", id, "a", go), human);
      const { gate: _gate, waits: _waits, ...rest } = paused;
      assert.deepEqual(answered, { ...rest, status: "running", seq: paused.seq + 1 });
      await turns(5);
      if (restart) {
        await api.close();
        ({ api, human } = await first.host());
        await turns(5);
      }
      assert.deepEqual(await api.read(id), answered);
      assert.deepEqual(types(await recorded(api, id, waiting.seq)), ["paused", "gate.answered"]);
      assert.equal(calls.length, 1, "no condition is judged");

      const resumed = await api.send(send("resume", id, "r"), human);
      assert.ok(!("paused" in resumed));
      const events = await until(api, id, answered.seq);
      assert.deepEqual(types(events), ["resumed", ...leads]);

      const plain = await api.send({ ...start(first.dir, "plain"), ...(stop && { until: stop }) });
      const before = await until(api, plain.id);
      const same = { ...go, gate: (await api.read(plain.id)).gate?.id };
      await api.send(send("answer", plain.id, "b", same), human);
      const after = await until(api, plain.id, before.length);
      assert.deepEqual(
        story(await recorded(api, id), id),
        story([...before, ...after], plain.id),
        "as if it had not been paused",
      );
    });
  }
}

await test("a pause at a gate that nobody answers leaves the gate open, and both watchers see it", async (t) => {
  const { api, human, dir } = await boot(t, wiring(), FACTORIES.gated);
  const { id } = await api.send(start(dir));
  const opened = await until(api, id);
  const waiting = await api.read(id);
  const feeds = [api.watch(id, waiting.seq), api.watch(null, opened.at(-1)?.pos)];
  const firsts = feeds.map((feed) => feed.next());
  await api.send(send("pause", id, "p"), human);
  const noted = await api.send(send("annotate", id, "n", { type: "message" }), human);
  assert.deepEqual(noted, { ...waiting, seq: waiting.seq + 2, paused: true });
  assert.deepEqual(await api.send(send("resume", id, "r"), human), {
    ...waiting,
    seq: waiting.seq + 3,
  });
  for (const [index, feed] of feeds.entries()) {
    const seen = [await firsts[index], await feed.next(), await feed.next()];
    const got = seen.map((item) => item?.value?.type);
    assert.deepEqual(got, ["paused", "annotated", "resumed"]);
  }
  const go = { gate: waiting.gate?.id, text: "go" };
  await api.send(send("answer", id, "a", go), human);
  assert.equal((await until(api, id, waiting.seq)).at(-1)?.type, "completed");
});

await test("a task that is paused and held goes on when both are lifted, in either order", async (t) => {
  for (const resumeFirst of [true, false]) {
    const { wired, calls, held } = holding((_, nth) => nth === 1);
    const first = await boot(t, wired, FACTORIES.gated);
    const { id } = await first.api.send(start(first.dir));
    await soon(() => held.length === 1, "the call was made");
    const paused = await first.api.send(send("pause", id, "p"), first.human);
    await first.api.close();

    const changed = holding(() => false);
    const holds = await first.host({
      ...wired,
      turn: Object.assign(changed.wired.turn, { version: "2" }),
    });
    const { error, ...rest } = await holds.api.read(id);
    assert.deepEqual([error?.code, rest], ["unbound", paused], "the snapshot shows both");
    if (resumeFirst) {
      const resumed = await holds.api.send(send("resume", id, "r"), holds.human);
      assert.deepEqual([resumed.error, "paused" in resumed], [error, false]);
      await turns(5);
    }
    await holds.api.close();
    assert.equal(changed.calls.length, 0);

    const back = await first.host();
    if (!resumeFirst) {
      await turns(5);
      assert.deepEqual([await back.api.read(id), calls.length], [paused, 1]);
      await back.api.send(send("resume", id, "r"), back.human);
    }
    assert.equal((await until(back.api, id)).at(-1)?.type, "gate.opened");
    assert.deepEqual(calls, [calls[0], calls[0]]);
    await back.api.close();
  }
});

await test("a refused pause or resume records nothing", async (t) => {
  const wired = wiring((x) => {
    if (x.request === "fail") throw new Error("no");
  });
  const { api, human, dir, home } = await boot(t, wired, FACTORIES.gated);
  const { id } = await api.send(start(dir));
  await until(api, id);
  const waiting = await api.read(id);
  /** @type {[string, string, Snapshot][]} */
  const wrong = [["resume", id, waiting]];
  for (const how of ["completed", "failed", "cancelled"]) {
    const { id: task } = await api.send({
      ...start(dir, how),
      request: how === "failed" ? "fail" : how,
    });
    const events = await until(api, task);
    const { gate } = await api.read(task);
    const go = send("answer", task, `${how}-end`, { gate: gate?.id, text: "go" });
    const end = how === "cancelled" ? send("cancel", task, `${how}-end`) : go;
    if (how !== "failed") await api.send(end, human);
    if (how !== "failed") await until(api, task, events.length);
    const ended = await api.read(task);
    assert.equal(ended.status, how);
    wrong.push(["pause", task, ended], ["resume", task, ended]);
  }
  for (const [kind, task, before] of wrong) {
    await assert.rejects(api.send(send(kind, task, "no"), human), refusal("conflict"));
    assert.deepEqual(await api.read(task), before);
  }
  await assert.rejects(api.send(send("pause", id, "no")), refusal("forbidden"));
  for (const kind of ["pause", "resume"]) {
    await assert.rejects(api.send(send(kind, id, "no"), {}), refusal("forbidden"));
    await assert.rejects(api.send(send(kind, "absent", "no"), human), refusal("missing"));
    await assert.rejects(api.send(send(kind, id, "no", { by: "" }), human), refusal("invalid"));
    await assert.rejects(api.send(send(kind, id, "no", { note: "x" }), human), refusal("invalid"));
  }
  assert.deepEqual(await api.read(id), waiting);

  const paused = await api.send(send("pause", id, "p"), human);
  await assert.rejects(api.send(send("pause", id, "no"), human), refusal("conflict"));
  await assert.rejects(api.send({ ...start(dir, "no"), from: id }), refusal("conflict"));
  assert.deepEqual(await api.read(id), paused);
  let committed = 0;
  for (const [, , { seq }] of wrong.filter(([kind]) => kind === "resume")) committed += seq;
  await api.close();
  const { commands, tasks, events } = rows(home);
  // Four starts, two ends and the one pause that was taken.
  assert.deepEqual([tasks, commands, events], [4, 7, committed + 1]);
});

await test("a repeated key returns the snapshot of now, and with other content it is a conflict", async (t) => {
  const wired = wiring();
  const first = await boot(t, wired, FACTORIES.gated);
  let { api, human } = first;
  const { id } = await api.send(start(first.dir));
  await until(api, id);
  const pause = send("pause", id, "p", { by: "user:ana" });
  const resume = send("resume", id, "r");
  const paused = await api.send(pause, human);
  assert.deepEqual(await api.send(pause, human), paused);
  await assert.rejects(api.send({ ...pause, by: "user:ben" }, human), refusal("conflict"));
  await assert.rejects(api.send({ ...pause, kind: "resume" }, human), refusal("conflict"));
  const waiting = await api.send(resume, human);
  assert.deepEqual(await api.send(pause, human), waiting, "it does not pause again");
  const go = send("answer", id, "a", { gate: waiting.gate?.id, text: "go" });
  await api.send(go, human);
  await until(api, id, waiting.seq);
  const ended = await api.read(id);
  assert.equal(ended.status, "completed");
  for (const restart of [false, true]) {
    if (restart) {
      await api.close();
      ({ api, human } = await first.host());
    }
    for (const command of [pause, resume]) {
      assert.deepEqual(await api.send(command, human), ended);
      await assert.rejects(api.send({ ...command, by: "other" }, human), refusal("conflict"));
    }
  }
  assert.equal(wired.calls.length, 3);
});

/** @type {[string, Partial<Limits>][]} */
const CLOCKS = [
  ["stall", { stall: 40 }],
  ["wall", { stall: 100_000, wall: 40 }],
];
for (const [clock, limits] of CLOCKS) {
  await test(`the ${clock} clock stands still for a paused call and starts anew for the next`, async (t) => {
    const { wired, held } = holding(() => true);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { api, human, dir } = await boot(t, { ...wired, limits }, FACTORIES.gated);
    const { id } = await api.send(start(dir));
    await soon(() => held.length === 1, "the call was made");
    t.mock.timers.tick(39);
    await api.send(send("pause", id, "p"), human);
    t.mock.timers.tick(50_000);
    await turns(5);
    const resumed = await api.send(send("resume", id, "r"), human);
    t.mock.timers.tick(50_000);
    await turns(5);
    assert.deepEqual(await api.read(id), resumed, "no clock while the function still works");
    at(held).settle();
    await soon(() => held.length === 2, "the call was made");
    t.mock.timers.tick(39);
    await turns(5);
    assert.deepEqual(await api.read(id), resumed, "the new call has its whole time");
    t.mock.timers.tick(1);
    const events = await until(api, id);
    const { error } = await api.read(id);
    assert.match(error?.message ?? "", new RegExp(`${clock} limit of 40 ms`));
    assert.equal(events.filter((event) => event.type === "entered").length, 1, "one visit");
  });
}

const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;

await test("a home whose only task is paused has no timer", async (t) => {
  const { wired, held } = holding(() => true);
  const { api, human, dir } = await boot(t, wired, FACTORIES.gated);
  const before = timers();
  const { id } = await api.send(start(dir));
  await soon(() => held.length === 1, "the call was made");
  assert.equal(timers(), before + 1, "the stall clock of the call");
  await api.send(send("pause", id, "p"), human);
  at(held).settle();
  await turns(5);
  assert.equal(timers(), before);
});

await test("a hundred pauses and resumes leave two hundred events and keys, and nothing else", async (t) => {
  const { wired } = holding(() => false);
  const first = await boot(t, wired, FACTORIES.gated);
  const { id } = await first.api.send(start(first.dir));
  await until(first.api, id);
  await first.api.close();
  const before = rows(first.home);
  const { api, human } = await first.host();
  for (let round = 0; round < 100; round++) {
    await api.send(send("pause", id, `p${round}`), human);
    await api.send(send("resume", id, `r${round}`), human);
  }
  await api.close();
  const { events = 0, commands = 0, ...rest } = before;
  assert.deepEqual(rows(first.home), { ...rest, events: events + 200, commands: commands + 200 });
});
