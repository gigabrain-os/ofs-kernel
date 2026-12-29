// stage and from on start (API.md, DECISIONS.md 8): a task enters at a named stage, and a new
// task continues an ended one from its results, in its sessions, on the factory as it is now.
import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, turns, until, wiring } from "./support.mjs";

// The checked factory with one stage more that no edge leads to.
const ASIDE = `${FACTORIES.checked}    aside:
      worker: maker
      prompt: Step aside.
      to: end
`;

/** @param {import("node:test").TestContext} t @param {string} home @param {Wiring} wired */
async function boot(t, home, wired) {
  const human = {};
  const api = await open({ ...wired, home, human });
  t.after(() => api.close());
  return { api, human };
}

/** @param {Wired} wired @param {string} task @returns {JsonObject[]} */
function work(wired, task) {
  return wired.calls.filter((call) => call.task === task && call.kind === "work");
}

/** @param {Wired} wired @param {string} task @returns {JsonObject | undefined} */
function space(wired, task) {
  return wired.calls.find((call) => call.task === task && "repositories" in call);
}

// Start a task, follow it to its gate or its end, and stop it there when it waits.
/** @param {Api} api @param {object} human @param {JsonObject} command @returns {Promise<Snapshot>} */
async function ended(api, human, command) {
  const { id } = await api.send(command);
  await until(api, id);
  const paused = await api.read(id);
  if (paused.status !== "waiting") return paused;
  return api.send({ kind: "cancel", key: `stop-${id}`, id }, human);
}

await test("a task enters at a stage that start cannot reach, on visit 1", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const { api } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, ASIDE);
  const command = { ...start(dir, "aside"), stage: "aside" };
  const { id } = await api.send(command);
  const events = await until(api, id);
  assert.deepEqual(
    events.map((event) => event.type),
    ["started", "requested", "prepared", "entered", "requested", "returned", "routed", "completed"],
    "the workspace comes first and no edge of start is followed",
  );
  assert.deepEqual(
    [events[0]?.data.stage, events[0]?.data.from, events[3]?.data.stage, events[3]?.data.visit],
    ["aside", null, "aside", 1],
  );
  assert.deepEqual(
    work(wired, id).map((call) => [call.visit, call.stage, call.previous, call.results]),
    [[1, "aside", null, {}]],
  );
  assert.equal((await api.read(id)).output, "aside 1");
  assert.equal((await api.send(command)).id, id, "the same command again is the same task");
  await assert.rejects(api.send({ ...command, stage: "make" }), refusal("conflict"));
  await assert.rejects(api.send(start(dir, "aside")), refusal("conflict"), "stage is content");

  const plain = await api.send(start(dir, "plain"));
  const first = (await until(api, plain.id))[0];
  assert.deepEqual([first?.data.stage, first?.data.from], [null, null]);
  assert.deepEqual(work(wired, plain.id)[0]?.stage, "make", "without stage a task passes start.to");
});

await test("a stage the plan does not have, or that is no name, is invalid and starts nothing", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const { api } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, ASIDE);
  for (const stage of ["nowhere", "end", "start", "__proto__", "", 7, null, ["aside"]]) {
    const command = { ...start(dir, `stage-${JSON.stringify(stage)}`), stage };
    await assert.rejects(api.send(command), refusal("invalid"), JSON.stringify(stage));
  }
  const idle = turns(10).then(() => "idle");
  assert.equal(await Promise.race([api.watch(null).next(), idle]), "idle", "no task began");
  assert.deepEqual(wired.calls, []);
});

await test("a chain of three tasks keeps the session names of the first", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const { api, human } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.checked);
  const first = await ended(api, human, start(dir, "first"));
  const record = await until(api, first.id);
  const second = await ended(api, human, { ...start(dir, "second"), from: first.id });
  const third = await api.send({ ...start(dir, "third"), from: second.id, stage: "show" });
  const opened = await until(api, third.id);
  assert.equal(new Set([first.id, second.id, third.id]).size, 3, "each task has its own ID");

  // Every conversation goes on: the child session of make and the scope session of the foreman.
  const sessions = { make: `${first.id}/make`, show: `${first.id}/foreman` };
  for (const call of [...work(wired, second.id), ...work(wired, third.id)]) {
    assert.equal(call.session, sessions[/** @type {"make" | "show"} */ (call.stage)]);
  }
  assert.deepEqual(
    opened.filter((event) => event.type === "entered").map((event) => event.data.session),
    [sessions.show],
  );
  const waiting = await api.read(third.id);
  const redo = { kind: "answer", key: "redo", id: third.id, gate: waiting.gate?.id, text: "redo" };
  await api.send(redo, human);
  await until(api, third.id, waiting.seq);
  const judged = wired.calls.filter((call) => call.task === third.id && call.kind === "judge");
  assert.deepEqual([...new Set(judged.map((call) => call.session))], [sessions.show]);

  // The second task began from what the first finished, and the third from the second.
  assert.deepEqual(
    work(wired, second.id).map((call) => [call.visit, call.stage, call.previous]),
    [
      [1, "make", "show 2"],
      [2, "show", "make 1"],
    ],
  );
  assert.deepEqual(work(wired, second.id)[0]?.results, {
    make: { visit: 0, text: "make 1", answers: {} },
    show: { visit: 0, text: "show 2", answers: {} },
  });
  const [shown, remade] = work(wired, third.id);
  assert.deepEqual([shown?.visit, shown?.stage, shown?.previous], [1, "show", "show 2"]);
  assert.deepEqual([remade?.visit, remade?.stage, remade?.previous], [2, "make", "show 1"]);
  assert.deepEqual(remade?.answers, { review: { text: "redo", note: null } });
  assert.deepEqual(remade?.results, {
    make: { visit: 0, text: "make 1", answers: {} },
    show: { visit: 1, text: "show 1", answers: { review: { text: "redo", note: null } } },
  });

  // Each task asked for its workspace once and was told which task and directory it continues.
  assert.deepEqual(
    [first, second, third].map(({ id }) => space(wired, id)?.from),
    [null, { task: first.id, dir: first.dir }, { task: second.id, dir: second.dir }],
  );
  assert.equal(wired.calls.filter((call) => "repositories" in call).length, 3);
  assert.ok(wired.calls.every((call) => "repositories" in call || !("from" in call)));

  // The named tasks are as they ended: no event, no change.
  assert.deepEqual(await api.read(first.id), first);
  assert.deepEqual(await api.read(second.id), second);
  assert.deepEqual(await until(api, first.id), record);
});

await test("from names an ended task of this home; anything else is refused and starts nothing", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const { api, human } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.gated);
  const open1 = await api.send(start(dir, "open"));
  await until(api, open1.id);
  const calls = wired.calls.length;
  /** @type {[unknown, FaultCode][]} */
  const refused = [
    ["absent", "missing"],
    [open1.id, "conflict"],
    ["", "invalid"],
    [7, "invalid"],
    [null, "invalid"],
    [{ id: open1.id }, "invalid"],
  ];
  for (const [from, code] of refused) {
    const command = { ...start(dir, `from-${JSON.stringify(from)}`), from };
    await assert.rejects(api.send(command), refusal(code), JSON.stringify(from));
  }
  assert.equal(wired.calls.length, calls);

  // A task that completed, failed or was cancelled can each be continued, more than once.
  const cancelled = await api.send({ kind: "cancel", key: "stop", id: open1.id }, human);
  const again = { ...start(dir, "again"), from: open1.id };
  const one = await api.send(again);
  const two = await api.send({ ...again, key: "again-2" });
  assert.notEqual(one.id, two.id, "the host does not refuse a second continuation");
  assert.equal((await api.send(again)).id, one.id);
  await assert.rejects(
    api.send({ ...again, from: two.id }),
    refusal("conflict"),
    "from is content",
  );
  await assert.rejects(api.send(start(dir, "again")), refusal("conflict"), "from is content");
  assert.deepEqual(await api.read(open1.id), cancelled);
  const failed = await ended(api, human, start(await factory(root, FACTORIES.looping), "fails"));
  assert.equal(failed.status, "failed");
  const retried = await ended(api, human, { ...start(dir, "retry"), from: failed.id });
  assert.equal(work(wired, retried.id)[0]?.session, `${failed.id}/foreman`);
  assert.deepEqual(await api.read(failed.id), failed, "failed stays final");
});

await test("a continued task takes its own factory as it was corrected", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const { api, human } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.checked);
  const first = await ended(api, human, start(dir, "first"));
  // The correction rewords one stage and renames the other, so its result has no stage to go to.
  const corrected = FACTORIES.checked
    .replace("Make it.", "Make it small.")
    .replaceAll("show", "present");
  await writeFile(join(dir, "factory.yaml"), corrected);
  const second = await api.send({ ...start(dir, "second"), from: first.id });
  await until(api, second.id);
  const [made, presented] = work(wired, second.id);
  assert.deepEqual(
    [made?.prompt, made?.stage, presented?.stage],
    ["Make it small.", "make", "present"],
  );
  assert.deepEqual(made?.results, { make: { visit: 0, text: "make 1", answers: {} } });
  assert.deepEqual(
    [made?.previous, made?.answers],
    [null, {}],
    "the last finished stage of the named task is not in the plan any more",
  );
  assert.equal(work(wired, first.id)[0]?.prompt, "Make it.");
  assert.equal((await api.read(second.id)).stage, "present");
});

await test("a continuation is kept across a restart", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const before = wiring();
  const human = {};
  const first = await open({ ...before, home, human });
  const dir = await factory(root, FACTORIES.checked);
  const earlier = await ended(first, human, start(dir, "first"));
  const { id } = await first.send({ ...start(dir, "second"), from: earlier.id, stage: "show" });
  const opened = await until(first, id);
  const waiting = await first.read(id);
  await first.close();

  const after = wiring();
  const { api, human: again } = await boot(t, home, after);
  assert.deepEqual(await api.read(id), waiting);
  assert.deepEqual(await api.read(earlier.id), earlier);
  assert.deepEqual(await until(api, id), opened);
  await api.send({ kind: "answer", key: "redo", id, gate: waiting.gate?.id, text: "redo" }, again);
  await until(api, id, waiting.seq);
  const [remade] = work(after, id);
  assert.deepEqual([remade?.visit, remade?.stage, remade?.dir], [2, "make", waiting.dir]);
  assert.equal(remade?.session, `${earlier.id}/make`, "session names persist across restarts");
  assert.deepEqual(remade?.results, {
    make: { visit: 0, text: "make 1", answers: {} },
    show: { visit: 1, text: "show 1", answers: { review: { text: "redo", note: null } } },
  });
  assert.equal(space(after, id), undefined, "workspace is not called again");
  assert.deepEqual(space(before, id)?.from, { task: earlier.id, dir: earlier.dir });
});

await test("a file prompt changed after start leaves the task on the pinned text", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(
    root,
    FACTORIES.gated.replace("prompt: Draft it.", "prompt: {file: stages/draft.md}"),
  );
  await mkdir(join(dir, "stages"));
  await writeFile(join(dir, "stages", "draft.md"), "Draft it.\n");
  const before = wiring();
  const first = await open({ ...before, home, human: {} });
  const { id } = await first.send(start(dir));
  await until(first, id);
  const waiting = await first.read(id);
  await writeFile(join(dir, "stages", "draft.md"), "Draft it twice.\n");
  await first.close();

  const after = wiring();
  const { api, human } = await boot(t, home, after);
  await api.send({ kind: "answer", key: "redo", id, gate: waiting.gate?.id, text: "redo" }, human);
  await until(api, id, waiting.seq);
  assert.deepEqual(
    [...work(before, id), ...work(after, id)].map((call) => [call.visit, call.prompt]),
    [
      [1, "Draft it.\n"],
      [2, "Draft it.\n"],
    ],
  );
  // A task that continues it pins the factory as it is now.
  await api.send({ kind: "cancel", key: "stop", id }, human);
  const next = await api.send({ ...start(dir, "next"), from: id });
  await until(api, next.id);
  assert.equal(work(after, next.id)[0]?.prompt, "Draft it twice.\n");
});

await test("the 33rd visit is counted for the new task alone", async (t) => {
  const root = await scratch(t);
  const wired = wiring((x) =>
    x.kind === "judge" ? { yes: x.prompt.startsWith("Another") } : undefined,
  );
  const { api, human } = await boot(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.looping);
  const spent = await ended(api, human, start(dir, "spent"));
  assert.equal(spent.error?.code, "limit");
  const { id } = await api.send({ ...start(dir, "fresh"), from: spent.id });
  const events = await until(api, id);
  const visits = events
    .filter((event) => event.type === "entered")
    .map((event) => event.data.visit);
  assert.deepEqual(
    visits,
    Array.from({ length: 32 }, (_, index) => index + 1),
  );
  assert.equal((await api.read(id)).error?.code, "limit");
  const mine = work(wired, id);
  assert.equal(mine.length, 32);
  assert.deepEqual(
    [mine[0]?.previous, mine[0]?.results],
    ["spin 32", { spin: { visit: 0, text: "spin 32", answers: {} } }],
  );
  assert.ok(mine.every((call) => call.session === `${spent.id}/foreman`));
});
