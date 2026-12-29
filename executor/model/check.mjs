// Checks model/Host.tla with TLC: once with every guard on, which must hold, and once with each
// guard off, which must break the invariant that guard is there for. Needs Java and
// tla2tools.jar; pass the jar as TLA_JAR. Without them it says so and exits 0: the model is
// outside the lock.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const GUARDS = {
  CommitFirst: "NothingOnUnpersisted",
  SameId: "NoEffectTwice",
  OneWriter: "OneRecordEach",
  OwnGate: "OnlyItsOwnGate",
  HumanOnly: "OnlyTheHuman",
};
const jar = process.env.TLA_JAR ?? "";
const java = process.env.JAVA ?? "java";
if (!existsSync(jar) || spawnSync(java, ["-version"]).status !== 0) {
  console.log("skipped: set TLA_JAR to tla2tools.jar and have java on the PATH (or in JAVA)");
  process.exit(0);
}

/** @param {string | null} off @returns {string} */
function run(off) {
  const work = mkdtempSync(join(tmpdir(), "ofs-model-"));
  const constants = Object.keys(GUARDS).map((guard) => `  ${guard} = ${guard === off ? "FALSE" : "TRUE"}`);
  const config = `SPECIFICATION Spec\nCONSTANTS\n${constants.join("\n")}\nINVARIANTS\n  ${Object.values(GUARDS).join("\n  ")}\n`;
  writeFileSync(join(work, "Host.cfg"), config);
  // TLC writes its trace files beside the specification, so it gets a copy.
  const spec = join(work, "Host.tla");
  copyFileSync(join(import.meta.dirname, "Host.tla"), spec);
  const args = ["-cp", jar, "tlc2.TLC", "-config", join(work, "Host.cfg"), "-metadir", work, spec];
  const { stdout } = spawnSync(java, args, { encoding: "utf8" });
  rmSync(work, { recursive: true, force: true });
  return stdout;
}

let failed = false;
const whole = run(null);
const holds = whole.includes("Model checking completed. No error has been found.");
console.log(`${holds ? "ok " : "BAD"}  every guard on: ${/\d+ distinct states found/.exec(whole)?.[0]}`);
failed ||= !holds;
for (const [guard, invariant] of Object.entries(GUARDS)) {
  const out = run(guard);
  const broken = /Invariant (\w+) is violated/.exec(out)?.[1];
  console.log(`${broken === invariant ? "ok " : "BAD"}  without ${guard}: ${broken ?? "nothing"} is violated`);
  if (process.argv.includes("--traces")) console.log(out.slice(out.indexOf("Error:"), out.indexOf("states generated")));
  failed ||= broken !== invariant;
}
process.exitCode = failed ? 1 : 0;
