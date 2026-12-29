// The five traces TLC finds in model/Host.tla when one guard of the protocol is taken away,
// replayed step by step on the host. Where the model without the guard goes wrong, the host
// has to hold: each test ends on the invariant the guard is there for.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { factory, refusal, scratch, start, until, waitFor, wiring } from "./support.mjs";

// The plan of the model: work, work, gate, work, gate, then the end.
const PLAN = `schemaVersion: "0.2.0"
name: sample
repositories: []
workerDefaults: {model: local}
blueprint:
  worker: lead
  start: {to: one}
  stages:
    one: {worker: lead, prompt: First., to: two}
    two:
      worker: lead
      prompt: Second.
      gates:
        review: {prompt: Good?, outputs: go}
      to: three
    three:
      worker: lead
      prompt: Third.
      gates:
        review: {prompt: Good?, outputs: go}
      to: end
`;

/** @param {import("node:test").TestContext} t @param {Wiring} wired */
async function home(t, wired) {
  const root = await scratch(t);
  const human = {};
  const options = { ...wired, home: join(root, "home"), human };
  const api = await open(options);
  t.after(() => api.close());
  return { api, human, options, dir: await factory(root, PLAN) };
}

/** @param {Api} api @param {string} id @returns {Promise<TaskEvent[]>} */
async function committed(api, id) {
  const { seq } = await api.read(id);
  const events = [];
  for await (const event of api.watch(id)) {
    if ("seq" in event) events.push(event);
    if (events.length === seq) break;
  }
  return events;
}

await test("without CommitFirst: Open, Dispatch, Run, Settle, Dispatch. The host has committed the first result and the second request when it makes the second call", async (t) => {
  /** @type {Api | undefined} */
  let host;
  /** @type {{ effect: string, journal: TaskEvent[] }[]} */
  const calls = [];
  const wired = wiring(async (x) => {
    assert.ok(host);
    calls.push({ effect: x.effect, journal: await committed(host, x.task) });
    return { text: x.stage };
  });
  const { api, dir } = await home(t, wired);
  host = api;
  const { id } = await api.send(start(dir));
  await until(api, id);
  const [first, second] = calls;
  assert.ok(first && second && calls.length === 2);
  const requested = { type: "requested", effect: second.effect };
  const last = second.journal.at(-1);
  assert.deepEqual({ type: last?.type, effect: last?.data.effect }, requested);
  const returned = second.journal.find((event) => event.type === "returned");
  assert.deepEqual([returned?.data.effect, returned?.data.text], [first.effect, "one"]);
  assert.equal(first.journal.at(-1)?.data.effect, first.effect, "a request is committed first");
});

await test("without SameId: Open, Dispatch, Run, Crash, Open, Dispatch, Run. The second call carries the effect ID of the first, so the work is done once", async (t) => {
  /** @type {Map<unknown, { text: string }>} */
  const stored = new Map();
  /** @type {JsonObject[]} */
  const calls = [];
  let work = 0;
  /** @param {boolean} returns @returns {Wiring} */
  const adapter = (returns) => {
    return wiring((x) => {
      const { signal: _signal, report: _report, ...input } = x;
      calls.push(input);
      if (!stored.has(x.effect)) work += 1;
      if (!stored.has(x.effect)) stored.set(x.effect, { text: `${x.stage} done` });
      return returns ? stored.get(x.effect) : new Promise(() => {});
    });
  };
  const { api, options, dir } = await home(t, adapter(false));
  const { id } = await api.send(start(dir));
  await waitFor(() => calls.length === 1);
  await api.close();
  const next = await open({ ...options, ...adapter(true), human: {} });
  t.after(() => next.close());
  await until(next, id);
  assert.deepEqual(calls[1], calls[0], "the same effect ID and the same input");
  assert.equal(new Set(calls.map((call) => call.effect)).size, 2, "two stages, two effect IDs");
  assert.equal(work, 2, "each effect did its work once");
});

await test("without OneWriter: Open a, Open b. The second open is refused and the first host goes on alone", async (t) => {
  const wired = wiring();
  const { api, options, dir } = await home(t, wired);
  await assert.rejects(open({ ...options, ...wiring(), human: {} }), refusal("conflict"));
  const { id } = await api.send(start(dir));
  const events = await until(api, id);
  const settled = events.filter((event) => event.type === "returned").map((e) => e.data.effect);
  assert.equal(new Set(settled).size, settled.length, "each result is recorded once");
  assert.deepEqual(
    settled,
    wired.calls.map((call) => call.effect),
  );
});

await test("without OwnGate: an answer that names another gate. The host refuses it and the open gate stays open", async (t) => {
  const { api, human, dir } = await home(t, wiring());
  const { id } = await api.send(start(dir));
  await until(api, id);
  const first = (await api.read(id)).gate?.id;
  await api.send({ kind: "answer", key: "first", id, gate: first, text: "go" }, human);
  await until(api, id, (await api.read(id)).seq);
  const waiting = await api.read(id);
  assert.notEqual(waiting.gate?.id, first, "a gate occurrence has its own ID");
  const stale = { kind: "answer", key: "second", id, gate: first, text: "go" };
  await assert.rejects(api.send(stale, human), refusal("conflict"));
  assert.deepEqual(await api.read(id), waiting);
});

await test("without HumanOnly: an answer from an agent. The host refuses whoever does not hold the human object", async (t) => {
  const { api, human, dir } = await home(t, wiring());
  const { id } = await api.send(start(dir));
  await until(api, id);
  const waiting = await api.read(id);
  const answer = { kind: "answer", key: "agent", id, gate: waiting.gate?.id, text: "go" };
  for (const agent of [undefined, {}, { ...human }, "human", true]) {
    await assert.rejects(api.send(answer, agent), refusal("forbidden"));
    await assert.rejects(api.send({ ...answer, by: "human" }, agent), refusal("forbidden"));
  }
  assert.deepEqual(await api.read(id), waiting);
  assert.equal((await api.send(answer, human)).id, id);
});
