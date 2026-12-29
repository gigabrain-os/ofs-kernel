import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

// F01: `answers` handed to a function is the live task state.
await test("a call left pending by a restart gets the same input again", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const rework = [];
  const script = (x) => {
    if (x.kind === "judge") {
      const said = x.answers.review;
      const yes = x.prompt.endsWith(`${said.text}.`);
      if (yes) said.note = "rewritten by the adapter"; // the adapter edits its own input
      return { yes };
    }
    if (x.visit === 1) return { text: "first" };
    rework.push(structuredClone({ effect: x.effect, answers: x.answers, results: x.results }));
    return new Promise(() => {});
  };
  const human = {};
  const first = await open({ ...wiring(script), home, human });
  const { id } = await first.send(start(await factory(root, FACTORIES.gated)));
  const opened = await until(first, id);
  const { gate } = await first.read(id);
  await first.send({ kind: "answer", key: "a", id, gate: gate.id, text: "redo", note: "tighter" }, human);
  while (rework.length < 1) await new Promise((r) => setTimeout(r, 5));
  await first.close();
  const next = await open({ ...wiring(script), home, human: {} });
  t.after(() => next.close());
  while (rework.length < 2) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(rework[0], rework[1], "same effect ID, same input");
});
