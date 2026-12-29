// DATA-4: a shared worker reference is valid OFS outside the profile, so it is `unsupported`.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { compile } from "../../../../executor/src/ofs/index.mjs";
import { FACTORIES, factory, refusal, scratch } from "../../../../executor/test/support.mjs";

await test("a shared worker staffing a stage is unsupported", async (t) => {
  const yaml = FACTORIES.checked.replace("worker: maker", "worker: warp/core/task-worker@1.0.0");
  await assert.rejects(compile(await factory(await scratch(t), yaml)), refusal("unsupported"));
});

await test("a shared foreman staffing the root is unsupported", async (t) => {
  const yaml = FACTORIES.checked.replace("  worker: lead\n  start", "  worker: warp/core/foreman@1.0.0\n  start");
  await assert.rejects(compile(await factory(await scratch(t), yaml)), refusal("unsupported"));
});
