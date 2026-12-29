// API.md and BUILD.md 5: a home opens again after a restart, whatever its path is.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

for (const name of ["relative", "percent%20sign", "back\\slash"]) {
  await test(`a ${name} home opens a second time`, async (t) => {
    const root = await scratch(t);
    const dir = await factory(root, FACTORIES.gated);
    const cwd = process.cwd();
    process.chdir(root);
    t.after(() => process.chdir(cwd));
    const home = name === "relative" ? "home" : join(root, name);
    const first = await open({ ...wiring(), home, human: {} });
    const { id } = await first.send(start(dir));
    await until(first, id);
    await first.close();
    const second = await open({ ...wiring(), home, human: {} });
    t.after(() => second.close());
    assert.equal((await second.read(id)).status, "waiting");
  });
}
