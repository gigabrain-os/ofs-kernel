// PROFILE.md: no duplicate keys, preserve declared gate order, do not silently downgrade.
// `true` and 'true' are two YAML keys that become one property, so one human gate vanishes.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { compile } from "../../../../executor/src/ofs/index.mjs";
import { FACTORIES, factory, scratch } from "../../../../executor/test/support.mjs";

await test("a factory that declares two gates is refused or keeps both", async (t) => {
  const yaml = FACTORIES.checked.replace(
    "review: {prompt: Good?, outputs: go | redo}",
    "true: {prompt: First?, outputs: go | redo}\n        'true': {prompt: Second?, outputs: go | redo}",
  );
  const compiled = await compile(await factory(await scratch(t), yaml)).catch((error) => error);
  if (compiled instanceof Error) return;
  assert.deepEqual(compiled.plan.stages.show.gates.map((gate) => gate.prompt), ["First?", "Second?"]);
});
