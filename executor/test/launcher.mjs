// A launcher as an operator would write it: it wires trusted functions and hands over to the client.
import { join } from "node:path";
import process from "node:process";
import { run } from "../src/cli/main.mjs";
import { durable } from "./durable.mjs";

await run(durable(join(process.env.OFS_HOME ?? ".", "adapter")));
