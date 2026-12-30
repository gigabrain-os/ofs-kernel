// The table of commands (DECISIONS.md 17): what a command said is in its event, and its key keeps
// only the hash of it.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { open } from "../src/host/index.mjs";
import { FACTORIES, factory, refusal, scratch, start, until, wiring } from "./support.mjs";

// Every value in every table of a closed home, as text.
/** @param {string} home @returns {string[]} */
function cells(home) {
  const db = new DatabaseSync(join(home, "journal.db"), { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    const rows = tables.flatMap(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all());
    return rows.flatMap((row) => Object.values(row).map(String));
  } finally {
    db.close();
  }
}

await test("what a command said is in the journal once, and its key still answers after a restart", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const first = {};
  const api = await open({ ...wiring(), home, human: first });
  const request = "long ".repeat(20_000);
  assert.equal(request.length, 100_000);
  const begin = { ...start(await factory(root, FACTORIES.gated)), request };
  const { id } = await api.send(begin);
  const opened = await until(api, id);
  const { gate } = await api.read(id);
  const remark = { kind: "annotate", key: "said", id, type: "message", data: { text: "a remark" } };
  const redo = { kind: "answer", key: "redo", id, gate: gate?.id, text: "redo", note: "a reason" };
  const cancel = { kind: "cancel", key: "stop", id, by: "user:who-cancels" };
  await api.send(remark, first);
  await api.send(redo, first);
  await until(api, id, opened.length + 1);
  const ended = await api.send(cancel, first);
  await api.close();

  const kept = cells(home);
  for (const text of [request, "a remark", "a reason", "user:who-cancels"]) {
    const found = kept.reduce((sum, cell) => sum + cell.split(text).length - 1, 0);
    assert.equal(found, 1, text.slice(0, 20));
  }
  // The hash is that of the text a key was compared by: the command with every field it may have.
  const content = JSON.stringify({ kind: "cancel", key: "stop", id, by: cancel.by });
  assert.ok(kept.includes(createHash("sha256").update(content).digest("hex")));

  const human = {};
  const next = await open({ ...wiring(), home, human });
  t.after(() => next.close());
  /** @type {[JsonObject, JsonObject][]} */
  const others = [
    [begin, { request: `${request}.` }],
    [remark, { data: { text: "another" } }],
    [redo, { note: "another" }],
    [cancel, { by: "user:other" }],
  ];
  for (const [command, other] of others) {
    assert.deepEqual(await next.send(command, human), ended);
    await assert.rejects(next.send({ ...command, ...other }, human), refusal("conflict"));
  }
});
