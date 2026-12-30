// workspace on start (API.md, DECISIONS.md 16): what the command says of its directory reaches
// started and the workspace function as it was sent, and nothing else.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import * as fc from "fast-check";
import { open } from "../src/host/index.mjs";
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

/** Trusted functions whose workspace call stays open, so that a restart repeats it. */
function preparing() {
  const wired = wiring();
  const { calls } = wired;
  /** @param {JsonObject} input */
  const pending = (input) => {
    calls.push(input);
    return new Promise(() => {});
  };
  return { ...wired, workspace: Object.assign(pending, { version: "1" }) };
}

/** @param {Wired} wired @param {string} id @returns {JsonObject | undefined} */
function space({ calls }, id) {
  return calls.find((call) => call.task === id && "repositories" in call);
}

/** @param {Api} api @param {string} id @returns {Promise<FeedItem | undefined>} */
async function born(api, id) {
  for await (const event of api.watch(null)) if (event.id === id) return event;
  return undefined;
}

/** @param {unknown} error */
function names(error) {
  assert.equal(/** @type {Fault} */ (error).path, "workspace");
  assert.match(String(error), /: workspace /);
  return refusal("invalid")(error);
}

/** @type {[string, JsonObject, unknown][]} */
const GIVEN = [
  ["nested values", { branch: "fix/é", pull: { number: 7, labels: ["a", null, true] } }, undefined],
  ["{}", {}, undefined],
  ["no workspace", {}, null],
];
for (const [name, object, none] of GIVEN) {
  await test(`started and the workspace function carry what the command gave, also when called again after a restart: ${name}`, async (t) => {
    const root = await scratch(t);
    const home = join(root, "home");
    const expected = none === null ? null : structuredClone(object);
    const given = none === null ? {} : { workspace: object };
    const before = preparing();
    const first = await open({ ...before, home, human: {} });
    const { id } = await first.send({ ...start(await factory(root, FACTORIES.checked)), ...given });
    // What the caller does with its object once send has returned concerns nobody.
    Object.assign(object, { branch: "other", pull: null });
    await waitFor(() => space(before, id) !== undefined);
    await first.close();

    const after = wiring();
    const api = await open({ ...after, home, human: {} });
    t.after(() => api.close());
    const [started] = await until(api, id);
    assert.deepEqual(started?.data.workspace, expected);
    assert.deepEqual(await born(api, id), started, "both kinds of watch show it");
    assert.deepEqual(space(before, id), {
      effect: `${id}.1`,
      task: id,
      request: "do it",
      repositories: [{ owner: "acme", name: "tools" }],
      workspace: expected,
      from: null,
    });
    assert.deepEqual(space(after, id), space(before, id), "the repeated call has the same input");
  });
}

await test("no turn, no check and no other event carries the workspace of the command", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home: join(root, "home"), human });
  t.after(() => api.close());
  const dir = await factory(root, FACTORIES.checked);
  const { id } = await api.send({ ...start(dir), workspace: { branch: "marked" } });
  const opened = await until(api, id);
  const { gate, seq } = await api.read(id);
  await api.send({ kind: "answer", key: "go", id, gate: gate?.id, text: "go" }, human);
  const events = [...opened, ...(await until(api, id, seq))];
  assert.equal(events.at(-1)?.type, "completed");
  const kinds = events.filter(({ type }) => type === "requested").map(({ data }) => data.kind);
  assert.deepEqual([...new Set(kinds)], ["workspace", "work", "check", "judge"]);
  const others = wired.calls.filter((call) => !("repositories" in call));
  assert.equal(others.length, wired.calls.length - 1);
  assert.ok(others.every((call) => !("workspace" in call)));
  assert.doesNotMatch(JSON.stringify([others, events.slice(1)]), /marked/);
});

await test("a workspace that is no JSON object of at most 65536 bytes, or that no function would read, is invalid and starts nothing", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const api = await open({ ...wired, home: join(root, "home"), human: {} });
  t.after(() => api.close());
  const dir = await factory(root, FACTORIES.checked);
  // {"text":"…"} spends 11 bytes on its frame; é is two bytes.
  const full = { text: `${"é".repeat((65536 - 12) / 2)}x` };
  const over = { text: `${full.text}x` };
  assert.equal(Buffer.byteLength(JSON.stringify(over)), 65537);
  for (const workspace of [null, [], [{}], "main", 7, new Map(), over]) {
    await assert.rejects(api.send({ ...start(dir), workspace }), names);
  }
  const bare = await factory(root, FACTORIES.gated);
  for (const workspace of [{ branch: "main" }, {}]) {
    await assert.rejects(api.send({ ...start(bare), workspace }), names, "no repositories");
  }
  const idle = turns(10).then(() => "idle");
  assert.equal(await Promise.race([api.watch(null).next(), idle]), "idle", "nothing is recorded");
  assert.deepEqual(wired.calls, []);

  // The refused commands left their key free, and an object of exactly the limit is taken.
  const { id } = await api.send({ ...start(dir), workspace: full });
  assert.deepEqual((await until(api, id))[0]?.data.workspace, full);
  assert.deepEqual(space(wired, id)?.workspace, full);
});

await test("a task that continues another has only the workspace its own command gave", async (t) => {
  const root = await scratch(t);
  const wired = wiring();
  const human = {};
  const api = await open({ ...wired, home: join(root, "home"), human });
  t.after(() => api.close());
  const dir = await factory(root, FACTORIES.checked);
  const first = await api.send({ ...start(dir), workspace: { branch: "main" } });
  await until(api, first.id);
  await api.send({ kind: "cancel", key: "stop", id: first.id }, human);
  const next = await api.send({ ...start(dir, "next"), from: first.id });
  const [started] = await until(api, next.id);
  assert.deepEqual([started?.data.from, started?.data.workspace], [first.id, null]);
  assert.equal(space(wired, next.id)?.workspace, null);
});

const objects = fc.dictionary(fc.string(), fc.jsonValue(), { maxKeys: 4 });

await test("a repeated key takes the same JSON text of workspace and no other, before and after a restart", async (t) => {
  const root = await scratch(t);
  const dir = await factory(root, FACTORIES.checked);
  let runs = 0;
  await fc.assert(
    fc.asyncProperty(objects, fc.option(objects, { nil: undefined }), async (one, other) => {
      const options = { ...preparing(), home: join(root, `home-${runs++}`), human: {} };
      const command = { ...start(dir), workspace: one };
      const same = JSON.stringify(one) === JSON.stringify(other);
      let api = await open(options);
      try {
        const sent = await api.send(command);
        for (const restarted of [false, true]) {
          assert.deepEqual(await api.send(structuredClone(command)), sent);
          const again = api.send({ ...command, workspace: other });
          if (same) assert.deepEqual(await again, sent);
          else await assert.rejects(again, refusal("conflict"));
          const started = /** @type {TaskEvent} */ (await born(api, sent.id));
          assert.equal(JSON.stringify(started.data.workspace), JSON.stringify(one));
          if (restarted) continue;
          await api.close();
          api = await open(options);
        }
      } finally {
        await api.close();
      }
    }),
    {
      ...settings(40),
      examples: [
        [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
        [{ a: 1 }, { a: 1 }],
        [{ a: 1 }, undefined],
        [{}, undefined],
        [JSON.parse('{"__proto__":{"a":1}}'), {}],
      ],
    },
  );
});
