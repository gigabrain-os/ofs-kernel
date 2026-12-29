import { strict as assert } from "node:assert";
import { test } from "node:test";
import { compile } from "../../../../executor/src/ofs/index.mjs";
import { FACTORIES, factory, scratch } from "../../../../executor/test/support.mjs";

// F04: factory input that is refused with no code and no next.
const BASE = FACTORIES.checked;
const CASES = {
  "an empty x-ref": BASE.replace("x-ref: {check: sound}", "x-ref:"),
  "an unresolved alias": BASE.replace("name: sample", "name: *nope"),
};

for (const [name, yaml] of Object.entries(CASES)) {
  await test(`${name} is refused as invalid or unsupported`, async (t) => {
    const dir = await factory(await scratch(t), yaml);
    await assert.rejects(compile(dir), (error) => {
      assert.ok(["invalid", "unsupported"].includes(error.code), `${error.name}: ${error.message}`);
      return true;
    });
  });
}
