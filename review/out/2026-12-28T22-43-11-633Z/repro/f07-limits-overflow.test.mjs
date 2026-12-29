import { strict as assert } from "node:assert";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, start, until, wiring } from "../../../../executor/test/support.mjs";

// F07: Node timers treat a delay above 2^31-1 as 1 ms.
for (const limits of [{ stall: Infinity }, { wall: 30 * 24 * 3_600_000 }]) {
  const [[name, value]] = Object.entries(limits);
  await test(`limits.${name} = ${value} leaves a 20 ms call alone`, async (t) => {
    const root = await scratch(t);
    const script = (x) =>
      x.kind === "work" ? new Promise((r) => setTimeout(r, 20, { text: "ok" })) : undefined;
    let api;
    try {
      api = await open({ ...wiring(script), limits, home: join(root, "home"), human: {} });
    } catch (error) {
      assert.equal(error.code, "invalid", "refusing the limit at open is also fine");
      return;
    }
    t.after(() => api.close());
    const { id } = await api.send(start(await factory(root, FACTORIES.gated)));
    await until(api, id);
    const snapshot = await api.read(id);
    assert.equal(snapshot.status, "waiting", snapshot.error?.message);
  });
}
