#!/usr/bin/env node
// Review pipeline for the executor.
//   node review/run.mjs baseline             record the packet and tool configs as the trusted state
//   node review/run.mjs check [--base REF]   hard checks and risk assessment
//   node review/run.mjs review [--base REF]  check, then the reviewing agent and the optional refuter
//   node review/run.mjs followup RUN_DIR     the reviewer of RUN_DIR, in the same conversation, on what changed since
//   node review/run.mjs refute RUN_DIR       the refuter alone, on a finished reviewer run
//   node review/run.mjs snapshot RUN_DIR     record the executor as the state RUN_DIR reviewed
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;
const root = resolve(here, "..");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const config = readJson(join(here, "config.json"));
const executor = join(root, config.executor);
const packet = join(root, config.packet);
const baselinePath = join(here, "baseline.json");
const executorRequire = createRequire(join(executor, "package.json"));
const riskOrder = ["light", "standard", "core", "owner"];
const sourceDirs = ["src", "test"];

const sha = (text) => createHash("sha256").update(text).digest("hex");
const posix = (path) => path.split(sep).join("/");

function listFiles(dir, skipped = ["node_modules", ".git"]) {
  if (!existsSync(dir)) return [];
  const walk = (current) =>
    readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      if (skipped.includes(entry.name)) return [];
      const path = join(current, entry.name);
      return entry.isDirectory() ? walk(path) : [posix(relative(dir, path))];
    });
  return walk(dir).sort();
}

// A link is fingerprinted by its target, so one that appears or moves changes the digest.
const contentOf = (path) => (lstatSync(path).isSymbolicLink() ? `link:${readlinkSync(path)}` : readFileSync(path));

const digestTree = (dir) =>
  sha(listFiles(dir).map((file) => `${file}\0${sha(contentOf(join(dir, file)))}`).join("\n"));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

function snapshot() {
  const manifest = readJson(join(executor, "package.json"));
  const frozenJson = config.frozenJson.map((file) => [
    file,
    sha(JSON.stringify(canonical(readJson(join(executor, file))))),
  ]);
  const frozenText = config.frozenText.map((file) => [file, sha(readFileSync(join(executor, file)))]);
  return {
    packet: digestTree(packet),
    frozen: Object.fromEntries([...frozenJson, ...frozenText]),
    scripts: manifest.scripts,
    devDependencies: manifest.devDependencies,
  };
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.error) throw new Error(`cannot run ${command} ${args.join(" ")} in ${cwd}: ${result.error.message}`);
  return { code: result.status, output: `${result.stdout}${result.stderr}`.trim() };
}

const outcomeOf = (id, principles, status, detail) => ({ id, principles, status, detail });
const tail = (text, lines = 12) => text.split("\n").slice(-lines).join("\n");

function checkPacket(baseline) {
  const same = digestTree(packet) === baseline.packet;
  return outcomeOf("packet", ["PROC-1"], same ? "pass" : "fail", same ? "" : "packet differs from the recorded baseline");
}

function checkFrozen(baseline) {
  const now = snapshot();
  const changedFiles = Object.keys(baseline.frozen).filter((file) => now.frozen[file] !== baseline.frozen[file]);
  const changedScripts = Object.keys(baseline.scripts).filter((name) => now.scripts?.[name] !== baseline.scripts[name]);
  const sameTools = JSON.stringify(canonical(now.devDependencies)) === JSON.stringify(canonical(baseline.devDependencies));
  const problems = [
    ...changedFiles.map((file) => `config changed: ${file}`),
    ...changedScripts.map((name) => `baseline script changed: ${name}`),
    ...(sameTools ? [] : ["devDependencies changed"]),
  ];
  return outcomeOf("frozen", ["PROC-2"], problems.length ? "fail" : "pass", problems.join("; "));
}

function checkDependencies() {
  const declared = Object.keys(readJson(join(executor, "package.json")).dependencies ?? {}).sort();
  const allowed = [...config.runtimeDependencies].sort();
  const same = declared.join() === allowed.join();
  return outcomeOf("dependencies", ["ARCH-3"], same ? "pass" : "fail", same ? "" : `runtime dependencies are ${declared.join(", ")}`);
}

const sourceFiles = () =>
  [...sourceDirs, "types"].flatMap((dir) => listFiles(join(executor, dir)).map((file) => `${dir}/${file}`));

function checkSuppressions() {
  const pattern = new RegExp(config.suppressions.join("|"));
  const hits = sourceFiles().flatMap((file) =>
    readFileSync(join(executor, file), "utf8")
      .split("\n")
      .flatMap((line, index) => (pattern.test(line) ? [`${file}:${index + 1}`] : [])),
  );
  return outcomeOf("suppressions", ["PROC-3"], hits.length ? "fail" : "pass", hits.join(", "));
}

function fixtureNouns() {
  const { parse } = executorRequire("yaml");
  const words = new Set();
  const add = (text) => String(text).toLowerCase().match(/[a-z]+/g)?.forEach((word) => words.add(word));
  for (const file of listFiles(join(packet, "fixtures")).filter((name) => name.endsWith("factory.yaml"))) {
    const factory = parse(readFileSync(join(packet, "fixtures", file), "utf8"));
    add(factory.name);
    for (const repository of factory.repositories ?? []) add(`${repository.owner} ${repository.name}`);
    for (const [name, stage] of Object.entries(factory.blueprint.stages)) {
      add(`${name} ${stage.worker} ${stage["x-ref"]?.check ?? ""}`);
      for (const [gate, body] of Object.entries(stage.gates ?? {})) add(`${gate} ${body.outputs}`);
    }
  }
  return words;
}

// Collects the words of string literals, template text and property names: the places a special case would live.
function codeWords(code) {
  const { parse } = executorRequire("@babel/parser");
  const words = new Set();
  const add = (text) => text.toLowerCase().match(/[a-z]+/g)?.forEach((word) => words.add(word));
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.type === "StringLiteral") add(node.value);
    if (node.type === "TemplateElement") add(node.value.raw);
    if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") add(node.property.name);
    if (node.type === "ObjectProperty" && node.key.type === "Identifier") add(node.key.name);
    Object.values(node).forEach(visit);
  };
  visit(parse(code, { sourceType: "module" }).program);
  return words;
}

function checkFixtureNouns() {
  const nouns = fixtureNouns();
  const hits = listFiles(join(executor, "src")).flatMap((file) => {
    const words = codeWords(readFileSync(join(executor, "src", file), "utf8"));
    return [...nouns].filter((noun) => words.has(noun)).map((noun) => ({ noun, file: `src/${file}` }));
  });
  const rejected = hits.filter((hit) => config.fixtureNouns.reject.includes(hit.noun));
  const describe = (list) => list.map((hit) => `${hit.noun} in ${hit.file}`).join(", ");
  if (rejected.length) return outcomeOf("fixture-nouns", ["DATA-2"], "fail", describe(rejected));
  return outcomeOf("fixture-nouns", ["DATA-2"], hits.length ? "flag" : "pass", describe(hits));
}

function checkBoundary() {
  const { code, output } = run("npm", ["run", "-s", "boundary"], executor);
  if (code === 0) return outcomeOf("boundary", ["ENG-1", "ARCH-1", "ARCH-4"], "pass", "");
  const start = output.indexOf("{");
  if (start < 0) return outcomeOf("boundary", ["ENG-1", "ARCH-1"], "fail", tail(output));
  const report = JSON.parse(output.slice(start));
  const onlySize = report.problems.every((problem) => problem === "size budget exceeded");
  const detail = `${JSON.stringify(report.counts)} total ${report.total}; ${report.problems.join("; ")}`;
  return onlySize
    ? outcomeOf("boundary", ["ARCH-4"], "flag", detail)
    : outcomeOf("boundary", ["ENG-1", "ARCH-1"], "fail", detail);
}

function checkQuick(name) {
  if (name === "boundary") return checkBoundary();
  const { code, output } = run("npm", ["run", "-s", name], executor);
  return outcomeOf(name, [], code === 0 ? "pass" : "fail", code === 0 ? "" : tail(output));
}

// Every reproduction from a finished review must keep passing, so a fix cannot undo an earlier one.
function checkRegressions() {
  const runs = join(here, "out");
  const finished = existsSync(runs) ? readdirSync(runs).filter((run) => existsSync(join(runs, run, "verdict.json"))) : [];
  const tests = finished
    .flatMap((run) => listFiles(join(runs, run, "repro")).filter((file) => file.endsWith(".test.mjs")).map((file) => `${run}/repro/${file}`))
    .filter((test) => !config.retiredReproductions.includes(test));
  if (tests.length === 0) return outcomeOf("regressions", ["PROC-5"], "skip", "no reproductions recorded yet");
  const { code, output } = run(process.execPath, ["--test", ...tests.map((test) => join(runs, test))], root);
  const failing = output.split("\n").filter((line) => line.startsWith("✖") && !line.includes("failing tests"));
  return outcomeOf("regressions", ["PROC-5"], code === 0 ? "pass" : "fail", [...new Set(failing)].join("\n"));
}

const isGitRepository = () => run("git", ["rev-parse", "--is-inside-work-tree"], executor).code === 0;

function checkMergeable(base) {
  if (!base) return outcomeOf("mergeable", [], "skip", "baseline review of the whole executor");
  const { code, output } = run("git", ["merge-tree", "--write-tree", base, "HEAD"], executor);
  return outcomeOf("mergeable", [], code === 0 ? "pass" : "fail", code === 0 ? "" : tail(output));
}

function changedFiles(base) {
  if (!base) return listFiles(executor).filter((file) => !file.startsWith("review/"));
  const { code, output } = run("git", ["diff", "--name-only", "--relative", `${base}...HEAD`], executor);
  if (code !== 0) throw new Error(`cannot list files changed since ${base}: ${output}`);
  return output.split("\n").filter(Boolean);
}

function assessRisk(files) {
  const levelOf = (file) =>
    config.risk.find((rule) => rule.paths.some((path) => file.startsWith(path)))?.level ?? config.unmatchedPathLevel;
  const byFile = files.map((file) => ({ file, level: levelOf(file) }));
  const level = byFile.reduce((top, item) => (riskOrder.indexOf(item.level) > riskOrder.indexOf(top) ? item.level : top), "light");
  const blocks = config.blocks[level].filter((block) => block !== "refute" || config.refute);
  return { level, blocks, drivers: byFile.filter((item) => item.level === level).map((item) => item.file) };
}

function loadBaseline() {
  if (!existsSync(baselinePath)) throw new Error(`no baseline at ${baselinePath}: run "node review/run.mjs baseline" first`);
  return readJson(baselinePath);
}

// Each reviewed state of the executor is kept, so a follow-up round can see what changed since.
const copyOf = (runDir) => join(here, "snapshots", basename(runDir));
const leftOut = ["node_modules", ".git", "review-feedback"];

function saveCopy(runDir) {
  cpSync(executor, copyOf(runDir), { recursive: true, filter: (source) => !leftOut.includes(basename(source)) });
}

function changedSince(copy) {
  if (!existsSync(copy)) throw new Error(`no snapshot at ${copy}: run "node review/run.mjs snapshot <run directory>" on the reviewed state`);
  const digests = (dir) => new Map(listFiles(dir, leftOut).map((file) => [file, sha(contentOf(join(dir, file)))]));
  const [then, now] = [digests(copy), digests(executor)];
  return [...new Set([...then.keys(), ...now.keys()])].filter((file) => then.get(file) !== now.get(file)).sort();
}

function check(base, previous) {
  if (base && !isGitRepository()) throw new Error(`--base ${base} needs a git repository in ${executor}`);
  const baseline = loadBaseline();
  const checks = [
    checkMergeable(base),
    checkPacket(baseline),
    checkFrozen(baseline),
    checkDependencies(),
    checkSuppressions(),
    checkFixtureNouns(),
    ...config.quickChecks.map(checkQuick),
    checkRegressions(),
  ];
  const files = previous ? changedSince(copyOf(previous)) : changedFiles(base);
  // Without a base every file counts as changed, so the frozen check decides whether configs moved.
  const risk = assessRisk(base || previous ? files : files.filter((file) => sourceDirs.concat("types").some((dir) => file.startsWith(`${dir}/`))));
  const failed = checks.filter((item) => item.status === "fail");
  const outcome = failed.length ? "reject" : risk.level === "owner" ? "escalate" : "review";
  return { base: base ?? null, previous: previous ? posix(relative(root, previous)) : null, outcome, risk, checks, files };
}

function writeRun(result) {
  const id = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(here, "out", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "hard.json"), `${JSON.stringify(result, null, 2)}\n`);
  return dir;
}

function brief(result, dir, instructions) {
  const flags = result.checks.filter((item) => item.status === "flag");
  const sinceCopy = result.previous && posix(relative(root, copyOf(result.previous)));
  const scope = result.previous
    ? `what changed since your last round: \`diff -ru -x node_modules -x .claude ${sinceCopy} executor\``
    : result.base
      ? `the diff from \`git -C executor diff --relative ${result.base}...HEAD\``
      : "the whole executor (baseline review)";
  return [
    "# Review brief",
    `- Run directory: ${posix(relative(root, dir))}`,
    `- Scope: ${scope}`,
    ...(result.previous ? [`- Previous run directory: ${result.previous}`] : []),
    `- Risk level: ${result.risk.level}`,
    `- Blocks to run: ${result.risk.blocks.filter((block) => block !== "refute").join(", ")}`,
    `- Files: ${result.files.filter((file) => !file.startsWith(".")).join(", ")}`,
    "- Hard check flags:",
    ...(flags.length ? flags.map((flag) => `  - ${flag.id} (${flag.principles.join(", ")}): ${flag.detail}`) : ["  - none"]),
    "",
    readFileSync(join(here, instructions), "utf8"),
  ].join("\n");
}

function runAgent(prompt, effort, session = []) {
  const settings = ["--settings", join(here, "agent-settings.json"), "--strict-mcp-config", "--permission-mode", "auto"];
  const args = ["-p", prompt, "--model", config.agent.model, "--effort", effort, ...session, ...settings];
  const result = spawnSync("claude", args, { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
  if (result.error) throw new Error(`cannot start the reviewing agent: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`the reviewing agent exited with code ${result.status}`);
}

// Every directory under dir, so that an empty one left behind is noticed.
function listDirectories(dir, skipped = ["node_modules", ".git"]) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !skipped.includes(entry.name))
    .flatMap((entry) => [entry.name, ...listDirectories(join(dir, entry.name)).map((name) => `${entry.name}/${name}`)])
    .sort();
}

const fingerprint = () => [executor, packet].map((dir) => digestTree(dir) + listDirectories(dir).join()).join();

// The agent harness leaves an empty .claude/.cc-writes in any directory its shell visits. Remove those.
function removeHarnessFolders(dir) {
  for (const name of listDirectories(dir).filter((path) => path.endsWith(".claude/.cc-writes")).reverse()) {
    const marker = join(dir, name);
    if (readdirSync(marker).length > 0) continue;
    rmdirSync(marker);
    if (readdirSync(resolve(marker, "..")).length === 0) rmdirSync(resolve(marker, ".."));
  }
}

function guarded(label, prompt, effort, session) {
  // The builder's own sessions leave the same folders, so clear them on both sides of the comparison.
  [executor, packet].forEach(removeHarnessFolders);
  const before = fingerprint();
  runAgent(prompt, effort, session);
  [executor, packet].forEach(removeHarnessFolders);
  if (fingerprint() !== before) {
    throw new Error(`${label} modified executor/ or packet/: discard this run and inspect the changes`);
  }
}

const SECOND_PASS =
  "A first pass left register entries unsure. Its findings.json is in the run directory. " +
  "Settle each unsure entry, re-examine the rest, and write the output files again.\n\n";

// One reviewer run at the given effort, followed by the refuter when the findings are contestable.
function reviewPass(result, dir, effort, prompt, session) {
  guarded("the reviewer", prompt, effort, session);
  const findings = readJson(join(dir, "findings.json"));
  const contestable = findings.some((item) => item.kind === "violation" || ["P0", "P1"].includes(item.severity));
  if (result.risk.blocks.includes("refute") && contestable) guarded("the refuter", brief(result, dir, "refuter.md"), effort);
  return readJson(join(dir, "verdict.json"));
}

// A fresh reviewer when `previous` is absent; otherwise the reviewer of that run, resumed in its own conversation.
function review(base, previous) {
  const result = check(base, previous);
  const dir = writeRun(result);
  report(result, dir);
  if (result.outcome !== "review") return result.outcome;
  const reviewer = previous ? readJson(join(previous, "session.json")).reviewer : randomUUID();
  writeFileSync(join(dir, "session.json"), `${JSON.stringify({ reviewer })}\n`);
  const prompt = brief(result, dir, previous ? "followup.md" : "reviewer.md");
  const resumed = ["--resume", reviewer];
  let verdict = reviewPass(result, dir, config.agent.effort, prompt, previous ? resumed : ["--session-id", reviewer]);
  if (verdict.outcome === "escalate") {
    console.log(`\nescalating to ${config.agent.escalationEffort} effort: ${verdict.reason}`);
    verdict = reviewPass(result, dir, config.agent.escalationEffort, SECOND_PASS + prompt, resumed);
  }
  saveCopy(dir);
  console.log(`\nverdict: ${verdict.outcome} — ${verdict.reason}\nreport: ${join(dir, "report.md")}`);
  return verdict.outcome;
}

// Run the refuter alone on a finished reviewer run, for a run whose refuting pass did not happen.
function refute(dir) {
  const result = readJson(join(dir, "hard.json"));
  guarded("the refuter", brief(result, dir, "refuter.md"), config.agent.effort);
  const verdict = readJson(join(dir, "verdict.json"));
  console.log(`\nverdict: ${verdict.outcome} — ${verdict.reason}`);
  return verdict.outcome;
}

function report(result, dir) {
  for (const item of result.checks) {
    console.log(`${item.status.padEnd(5)} ${item.id}${item.detail ? `\n      ${item.detail.replaceAll("\n", "\n      ")}` : ""}`);
  }
  console.log(`\nrisk: ${result.risk.level} (${result.risk.drivers.slice(0, 5).join(", ")})`);
  console.log(`blocks: ${result.risk.blocks.join(", ") || "none"}`);
  console.log(`hard outcome: ${result.outcome}\nrun: ${dir}`);
}

const exitCodes = { review: 0, approve: 0, reject: 1, "request-changes": 1, escalate: 2 };
const { positionals, values } = parseArgs({ allowPositionals: true, options: { base: { type: "string" } } });
const [command] = positionals;
if (command === "baseline") {
  writeFileSync(baselinePath, `${JSON.stringify(snapshot(), null, 2)}\n`);
  console.log(`baseline recorded at ${baselinePath}`);
} else if (command === "check") {
  const result = check(values.base);
  report(result, writeRun(result));
  process.exitCode = exitCodes[result.outcome];
} else if (command === "review") {
  process.exitCode = exitCodes[review(values.base)];
} else if (command === "followup" && positionals[1]) {
  process.exitCode = exitCodes[review(undefined, resolve(positionals[1]))];
} else if (command === "snapshot" && positionals[1]) {
  saveCopy(resolve(positionals[1]));
  console.log(`snapshot recorded at ${copyOf(resolve(positionals[1]))}`);
} else if (command === "refute" && positionals[1]) {
  process.exitCode = exitCodes[refute(resolve(positionals[1]))];
} else {
  console.error("usage: node review/run.mjs <baseline|check|review> [--base <git ref>] | <followup|refute|snapshot> <run directory>");
  process.exitCode = 64;
}
