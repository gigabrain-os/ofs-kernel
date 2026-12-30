// Judges one mutant: runs the kernel's tests cheapest first and stops at the first failure.
// Stryker calls it in the mutated copy of executor/; run.mjs sets that up.
// Every test file runs except readme.test.mjs, which compares the README with the line count of
// the source and cannot hold on source that Stryker has instrumented.
import { spawn } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const LATER = ["cli", "engine.property", "host.property", "ofs.property", "scopes.property"];
const files = readdirSync("test").filter((name) => name.endsWith(".test.mjs"));
/** @param {string} name @returns {string} */
const path = (name) => `test/${name}`;
const later = LATER.map((name) => `${name}.test.mjs`);
const apart = [...later, "crash.test.mjs", "readme.test.mjs"];
for (const name of apart) if (!files.includes(name)) throw new Error(`no test file ${name}`);
/** @param {string[]} names @returns {string[]} */
const tests = (...names) => ["--test", "--test-reporter=tap", ...names];
/** The seconds a stage may take and what it runs, cheapest first. @type {[string, number, string[]][]} */
const STAGES = [
  ["quick", 60, tests(...files.filter((name) => !apart.includes(name)).map(path))],
  ["contract", 60, ["../packet/tests/contract.mjs", "."]],
  ["later", 120, tests(...later.map(path))],
  ["crash", 180, tests(path("crash.test.mjs"))],
];

const { MUTATION_OUT: out = "." } = process.env;
const env = { ...process.env };
env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --import ./test/no-full-flush.mjs`.trim();
const mutant = env["__STRYKER_ACTIVE_MUTANT__"] ?? "none";

/**
 * Runs one stage in a process group of its own. The group is ended at the limit, and at the first
 * failed test: that decides the mutant, and a failed test can leave a timer that holds the process.
 * @param {[string, number, string[]]} stage @returns {Promise<boolean>}
 */
function passes([name, seconds, args]) {
  const began = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", ...args], {
      env,
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const end = () => {
      try {
        process.kill(-Number(child.pid), "SIGKILL");
      } catch {
        // It ended by itself in the meantime.
      }
    };
    let late = false;
    let failed = false;
    let rest = "";
    child.stdout.setEncoding("utf8").on("data", (text) => {
      process.stdout.write(text);
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      if (failed || !lines.some((line) => /^\s*not ok /.test(line))) return;
      failed = true;
      end();
    });
    const timer = setTimeout(() => {
      late = true;
      end();
    }, seconds * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const result = failed ? "fail" : late ? "timeout" : code === 0 ? "pass" : "fail";
      const line = { mutant, stage: name, result, ms: Date.now() - began };
      appendFileSync(join(out, "stages.jsonl"), `${JSON.stringify(line)}\n`);
      resolve(result === "pass");
    });
  });
}

// The crash tests fill the machine, so one mutant at a time runs them. SQLite's lock ends with its
// process; the connection is held here, because one that is collected would let go.
const turn = new DatabaseSync(join(out, "crash.lock"), { timeout: 3_600_000 });
for (const stage of STAGES) {
  if (stage[0] === "crash") turn.exec("BEGIN EXCLUSIVE");
  if (!(await passes(stage))) process.exit(1);
}
turn.close();
