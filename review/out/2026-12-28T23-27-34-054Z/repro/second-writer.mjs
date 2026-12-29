// A second writer in its own process: opens the home, reports what happened, and exits.
import process from "node:process";
import { open } from "../../../../executor/src/host/index.mjs";
import { wiring } from "../../../../executor/test/support.mjs";

try {
  const api = await open({ ...wiring(), home: process.argv[2], human: {} });
  await api.close();
  process.stdout.write("opened");
} catch (error) {
  process.stdout.write(error.code ?? String(error));
}
