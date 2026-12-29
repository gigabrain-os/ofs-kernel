// A second process for one home: prints the code open() refused it with. Given a task, it
// follows that task to its gate and prints the effects it ran.
import process from "node:process";
import { open } from "../src/host/index.mjs";
import { wiring } from "./support.mjs";

const [home, id] = process.argv.slice(2);
const wired = wiring();
try {
  const api = await open({ ...wired, home, human: {} });
  if (id !== undefined) {
    for await (const event of api.watch(id)) if (event.type === "gate.opened") break;
  }
  await api.close();
  process.stdout.write(JSON.stringify(wired.calls.map((call) => call.effect)));
} catch (error) {
  process.stdout.write(
    JSON.stringify(error instanceof Error && "code" in error ? error.code : String(error)),
  );
}
