// README "Limits": milliseconds from 1 to 2,147,483,647; any other value is refused with invalid.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { refusal, scratch, wiring } from "../../../../executor/test/support.mjs";

await test("a stall limit below 1 ms is refused", async (t) => {
  const home = join(await scratch(t), "home");
  await assert.rejects(async () => {
    const api = await open({ ...wiring(), home, human: {}, limits: { stall: 0.5 } });
    await api.close();
  }, refusal("invalid"));
});
