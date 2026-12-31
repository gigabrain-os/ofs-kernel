// A host for the tests of waits and questions: a call its `auto` does not answer is a promise the
// test holds, so nothing here depends on how long something takes.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { open } from "../src/host/index.mjs";
import { factory, scratch, soon, turns } from "./support.mjs";

export const HEAD = `schemaVersion: "0.2.0"\nname: sample\nworkerDefaults: {model: local}\n`;

/** @param {import("node:test").TestContext} t @param {string} yaml @param {{ auto?: (input: TrustedInput & JsonObject, name: string) => unknown, limits?: Partial<Limits> }} [given] */
export async function stage(t, yaml, { auto = () => undefined, limits } = {}) {
  const root = await scratch();
  const home = join(root, "home");
  const dir = await factory(root, yaml);
  /** @type {OpenCall[]} */
  const calls = [];
  /** @param {string} name @returns {TrustedFunction} */
  const bind = (name) => {
    /** @param {JsonObject} given @param {AbortSignal} signal @param {Report} report */
    const fn = (given, signal, report) => {
      const input = /** @type {OpenCall["input"]} */ (given);
      return new Promise((settle, reject) => {
        calls.push({ name, input, signal, report, settle, reject });
        const answer = auto(input, name);
        if (answer !== undefined) settle(answer);
      });
    };
    return Object.assign(fn, { version: "1" });
  };
  const wired = {
    turn: bind("turn"),
    before: { notes: bind("notes") },
    after: { sound: bind("sound") },
    wait: { merged: bind("merged") },
    workspace: bind("workspace"),
    ...(limits && { limits }),
  };
  let human = {};
  /** @type {Api | undefined} */
  let api;
  /** @param {Partial<Wiring>} [other] */
  const boot = async (other = {}) => {
    await api?.close();
    human = {};
    api = await open({ ...wired, ...other, home, human });
  };
  await boot();
  t.after(() => api?.close());
  const host = () => {
    assert.ok(api);
    return api;
  };
  return {
    calls,
    wired,
    dir,
    host,
    /** Close the home and open it again, with other functions where some are given. */
    reopen: boot,
    /** @param {JsonObject} [fields] @returns {Promise<string>} The ID of a task that was started. */
    async start(fields) {
      const command = { kind: "start", key: `s${calls.length}`, dir, request: "do it", ...fields };
      return (await host().send(command)).id;
    },
    /** @param {string} kind @param {string} id @param {JsonObject} [fields] */
    send: (kind, id, fields) =>
      host().send({ kind, id, key: crypto.randomUUID(), ...fields }, human),
    /** @param {string} id @param {JsonObject} fields An answer to what the task shows it waits for. */
    async answer(id, fields) {
      const { gate, waits } = await host().read(id);
      const command = {
        kind: "answer",
        id,
        key: crypto.randomUUID(),
        gate: gate?.id ?? waits?.gate,
      };
      return host().send({ ...command, ...fields }, human);
    },
    /** @param {number} nth @returns {Promise<OpenCall>} The nth call, from 0, once it was made. */
    async call(nth) {
      await soon(() => calls.length > nth, `call ${nth} was made`);
      await turns(2);
      const made = calls[nth];
      assert.ok(made);
      return made;
    },
    /** @param {string} id Wait until the host has nothing more to do, and return the snapshot. */
    async rest(id) {
      await turns(12);
      return host().read(id);
    },
    /** @param {string} id @param {number} [after] @returns {Promise<[string, JsonObject][]>} */
    async story(id, after = 0) {
      const events = await recorded(host(), id, after);
      return events.map(({ type, data }) => {
        const { at: _at, elapsed: _elapsed, bytes: _bytes, binding: _binding, ...kept } = data;
        return [type, kept];
      });
    },
  };
}

// The committed events of a task from after `after` to its last one now.
/** @param {Api} api @param {string} id @param {number} [after] @returns {Promise<TaskEvent[]>} */
export async function recorded(api, id, after = 0) {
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
