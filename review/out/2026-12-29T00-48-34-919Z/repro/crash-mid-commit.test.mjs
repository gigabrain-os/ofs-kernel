// BUILD.md 5: on restart resume committed progress. A crash while COMMIT is writing journal.db
// leaves a hot rollback journal; the next open has to roll it back and repeat the pending call.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { open } from "../../../../executor/src/host/index.mjs";
import { FACTORIES, factory, scratch, until, wiring } from "../../../../executor/test/support.mjs";

const EXECUTOR = new URL("../../../../executor/", import.meta.url).href;

// The product's own host, in a process that may not grow a file past the limit: the commit of a
// large result is killed after it has written the first page of journal.db.
// Node ignores SIGXFSZ; adding and removing a listener restores the default, which kills.
const CHILD = `
  process.on("SIGXFSZ", () => {});
  process.removeAllListeners("SIGXFSZ");
  const { open } = await import("${EXECUTOR}src/host/index.mjs");
  const { wiring, start } = await import("${EXECUTOR}test/support.mjs");
  const [home, dir] = process.argv.slice(1);
  const big = wiring(() => ({ text: "x".repeat(1_000_000) }));
  const api = await open({ ...big, home, human: {} });
  await api.send(start(dir));
  setTimeout(() => {}, 10_000);`;

await test("a home whose last commit was cut off opens and finishes the pending call", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const args = ["-c", 'ulimit -f 256; exec "$0" --no-warnings --input-type=module -e "$1" "$2" "$3"'];
  const run = spawnSync("/bin/bash", [...args, process.execPath, CHILD, home, dir], { encoding: "utf8" });
  assert.equal(run.signal, "SIGXFSZ", `the writer died in its commit: ${run.stderr}`);
  assert.deepEqual((await readdir(home)).toSorted(), ["journal.db", "journal.db-journal"]);

  const api = await open({ ...wiring(), home, human: {} });
  t.after(() => api.close());
  const feed = api.watch(null);
  const { value: started } = await feed.next();
  await feed.return();
  assert.equal((await until(api, started.id)).at(-1)?.type, "gate.opened");
});
