// A second process that keeps the home open long enough to drive its pending work.
import process from "node:process";
import { open } from "../../../../executor/src/host/index.mjs";
import { wiring } from "../../../../executor/test/support.mjs";

const [home = "", id = ""] = process.argv.slice(2);
const wired = wiring();
try {
  const api = await open({ ...wired, home, human: {} });
  for await (const event of api.watch(id)) if (event.type === "gate.opened") break;
  await api.close();
  process.stdout.write(JSON.stringify(wired.calls.map((call) => call.effect)));
} catch (error) {
  process.stdout.write(JSON.stringify(error.code ?? String(error)));
}
