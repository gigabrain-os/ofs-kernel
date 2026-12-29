// README: "A home or journal the process may not create, read or write is `invalid`".
import { strict as assert } from "node:assert";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { scratch, wiring } from "../../../../executor/test/support.mjs";

await test("a journal the process may not write is refused at open as invalid", async (t) => {
  const home = join(await scratch(t), "home");
  await (await open({ ...wiring(), home, human: {} })).close();
  const journal = join(home, "journal.db");
  await chmod(journal, 0o444);
  try {
    await assert.rejects(
      async () => (await open({ ...wiring(), home, human: {} })).close(),
      { code: "invalid" },
    );
  } finally {
    await chmod(journal, 0o644);
  }
});
