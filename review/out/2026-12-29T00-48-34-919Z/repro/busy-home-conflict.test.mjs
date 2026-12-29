// BUILD.md 5, one writer per home: a second host is told the home is held, also while the holder
// is committing. The holder is another process that appends large records without a pause.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { scratch, wiring } from "../../../../executor/test/support.mjs";

const HOLDER = `
  const { Journal } = await import("${new URL("../../../../executor/src/host/journal.mjs", import.meta.url).href}");
  const journal = new Journal(process.argv[1]);
  process.stdout.write("up");
  for (let i = 0; ; i++) {
    journal.append({ id: "t" + i, seq: 0, records: [{ type: "x", data: "y".repeat(400_000) }] });
  }`;

await test("every second writer is refused with conflict while the holder commits", async (t) => {
  const home = join(await scratch(t), "home");
  const holder = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", HOLDER, home]);
  t.after(() => holder.kill("SIGKILL"));
  await new Promise((up) => holder.stdout.once("data", up));
  const codes = {};
  for (let attempt = 0; attempt < 300; attempt++) {
    await assert.rejects(open({ ...wiring(), home, human: {} }), (error) => {
      codes[error.code] = (codes[error.code] ?? 0) + 1;
      return true;
    });
  }
  assert.deepEqual(codes, { conflict: 300 });
});
