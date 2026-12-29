// DATA-4: a key repeated through an alias is a duplicate key; today the later entry silently wins.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { compile } from "../../../../executor/src/ofs/index.mjs";
import { FACTORIES, factory, refusal, scratch } from "../../../../executor/test/support.mjs";

await test("a stage repeated through an alias key is invalid (it now drops the stage's check)", async (t) => {
  const yaml = FACTORIES.checked
    .replace("    make:", "    &s make:")
    .replace("    show:\n", "    *s :\n      worker: lead\n      prompt: Other.\n      to: show\n    show:\n");
  await assert.rejects(compile(await factory(await scratch(t), yaml)), refusal("invalid"));
});

await test("a gate repeated through an alias key is invalid (it now drops the first gate)", async (t) => {
  const yaml = FACTORIES.gated.replace(
    "review: {prompt: Good?, outputs: go | redo}",
    "&g review: {prompt: First?, outputs: go | redo}\n        *g : {prompt: Second?, outputs: go | redo}",
  );
  await assert.rejects(compile(await factory(await scratch(t), yaml)), refusal("invalid"));
});
