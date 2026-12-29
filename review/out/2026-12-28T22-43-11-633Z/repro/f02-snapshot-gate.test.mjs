import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

// F02: the gate in a snapshot is the live gate of the task.
await test("only a word the factory declares satisfies a gate", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const human = {};
  const api = await open({ ...wiring(), home, human });
  const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
  await until(api, id);
  const snapshot = await api.read(id);
  snapshot.gate.outputs = "ship"; // a client edits the snapshot it was given
  let code = "accepted";
  try {
    await api.send({ kind: "answer", key: "a", id, gate: snapshot.gate.id, text: "ship" }, human);
  } catch (error) {
    code = error.code;
  }
  await api.close();
  let reopen = "opened";
  try {
    await (await open({ ...wiring(), home, human: {} })).close();
  } catch (error) {
    reopen = `refused: ${error.code}: ${error.message}`;
  }
  assert.deepEqual({ code, reopen }, { code: "answer", reopen: "opened" });
});
