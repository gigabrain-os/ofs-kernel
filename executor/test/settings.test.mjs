// Worker settings (PROFILE.md "Worker settings", DECISIONS.md 12): the compiler resolves them by
// one rule and stores them beside the model binding. Every declaration below is written as the
// YAML a factory would hold, and every expected value is written out by hand.
import { strict as assert } from "node:assert";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { compile } from "../src/ofs/index.mjs";
import { factory, scratch } from "./support.mjs";

// What a worker has when no level declares a setting.
const NONE = {
  harness: null,
  runner: null,
  secrets: [],
  mcpServers: {},
  hooks: [],
  networkPolicy: null,
};

// A factory with two declared repositories, a foreman lead and a worker maker. root holds whole
// lines of factory.yaml; defaults is the value of workerDefaults, or null to leave it out.
/** @param {string} root @param {string | null} defaults @returns {string} */
function tree(root, defaults) {
  const line = defaults === null ? "" : `workerDefaults: ${defaults}\n`;
  return `schemaVersion: "0.2.0"
name: sample
repositories: [{owner: acme, name: tools}, {owner: acme, name: docs}]
${root}${line}blueprint:
  worker: lead
  start: {to: make}
  stages:
    make: {worker: maker, prompt: Make it., to: end}
`;
}

// Ways to put a runner named box into a tree, or something that only looks like one.
/** @type {Record<string, (dir: string) => Promise<void>>} */
const RUNNERS = {
  file: async (dir) => {
    await mkdir(join(dir, "runners"));
    await writeFile(join(dir, "runners", "box.yaml"), "image: small\n");
  },
  "text that is not YAML": async (dir) => {
    await mkdir(join(dir, "runners"));
    await writeFile(join(dir, "runners", "box.yaml"), "image: [\n\t{{ not yaml");
  },
  "a directory": (dir) =>
    mkdir(join(dir, "runners", "box.yaml"), { recursive: true }).then(() => {}),
  "a file named box.yml": async (dir) => {
    await mkdir(join(dir, "runners"));
    await writeFile(join(dir, "runners", "box.yml"), "image: small\n");
  },
  "a link to a file": async (dir) => {
    await mkdir(join(dir, "runners"));
    await writeFile(join(dir, "kept.yaml"), "image: small\n");
    await symlink(join(dir, "kept.yaml"), join(dir, "runners", "box.yaml"));
  },
  "a linked runners directory": async (dir) => {
    await mkdir(join(dir, "kept"));
    await writeFile(join(dir, "kept", "box.yaml"), "image: small\n");
    await symlink(join(dir, "kept"), join(dir, "runners"));
  },
};

/**
 * One row: the declarations, and either what maker is bound to or the refusal.
 * @typedef {object} Row
 * @property {string} name
 * @property {string} [root] Whole lines of factory.yaml.
 * @property {string | null} [defaults] The value of workerDefaults; null leaves it out.
 * @property {string} [lead] Lines of the foreman's frontmatter after workerRole.
 * @property {string} [maker] Lines of the worker's frontmatter.
 * @property {keyof typeof RUNNERS} [runner] What stands where runners/box.yaml would.
 * @property {string} [model] The model maker is bound to.
 * @property {object} [settings] The settings of maker.
 * @property {[FaultCode, string]} [refused] The code and the path of the refusal.
 */

const CLI = { type: "cli", model: "hm", reasoningLevel: "high", auth: { source: "environment" } };
const WHOLE =
  "{harness: {type: cli, model: hm, reasoningLevel: high, auth: {source: environment}}}";
const MAKER = "workers/maker/worker.md";
const DEFAULTS = "factory.yaml.workerDefaults";

/** @type {Row[]} */
const ROWS = [
  // Model and harness.
  { name: "nothing declared", model: "m", settings: NONE },
  {
    name: "a worker model replaces the default model",
    maker: "model: w",
    model: "w",
    settings: NONE,
  },
  { name: "a worker model of null inherits", maker: "model: null", model: "m", settings: NONE },
  {
    name: "a default harness reaches a worker whole, and its model is the binding",
    defaults: WHOLE,
    model: "hm",
    settings: { ...NONE, harness: CLI },
  },
  {
    name: "a harness without reasoningLevel and auth has null for both, and may name no model",
    defaults: '{harness: {type: cli, model: ""}}',
    model: "",
    settings: { ...NONE, harness: { type: "cli", model: "", reasoningLevel: null, auth: null } },
  },
  {
    name: "a harness with null for reasoningLevel and auth hands on null",
    defaults: "{harness: {type: cli, model: hm, reasoningLevel: null, auth: null}}",
    model: "hm",
    settings: { ...NONE, harness: { type: "cli", model: "hm", reasoningLevel: null, auth: null } },
  },
  {
    name: "a worker model over a default harness leaves no harness",
    defaults: WHOLE,
    maker: "model: w",
    model: "w",
    settings: NONE,
  },
  {
    name: "a worker harness over a default model",
    maker: 'harness: {type: codex, model: g, reasoningLevel: ""}',
    model: "g",
    settings: { ...NONE, harness: { type: "codex", model: "g", reasoningLevel: "", auth: null } },
  },
  {
    name: "a worker harness takes nothing of the default harness",
    defaults: WHOLE,
    maker: "harness: {type: codex, model: g}",
    model: "g",
    settings: { ...NONE, harness: { type: "codex", model: "g", reasoningLevel: null, auth: null } },
  },
  {
    name: "a worker harness with a secret for its auth",
    maker: "harness: {type: codex, model: g, auth: {source: secret, secretName: KEY}}",
    model: "g",
    settings: {
      ...NONE,
      harness: {
        type: "codex",
        model: "g",
        reasoningLevel: null,
        auth: { source: "secret", secretName: "KEY" },
      },
    },
  },
  {
    name: "a worker harness without type",
    defaults: WHOLE,
    maker: "harness: {model: g}",
    refused: ["unsupported", `${MAKER}.harness`],
  },
  {
    name: "a worker harness without model",
    defaults: WHOLE,
    maker: "harness: {type: codex}",
    refused: ["unsupported", `${MAKER}.harness`],
  },
  {
    name: "a worker harness whose type is null",
    maker: "harness: {type: null, model: g}",
    refused: ["unsupported", `${MAKER}.harness`],
  },
  {
    name: "a worker harness whose model is null",
    maker: "harness: {type: codex, model: null}",
    refused: ["unsupported", `${MAKER}.harness`],
  },
  {
    name: "a worker harness that only sets reasoningLevel",
    defaults: WHOLE,
    maker: "harness: {reasoningLevel: low}",
    refused: ["unsupported", `${MAKER}.harness`],
  },
  {
    name: "a worker harness of null",
    maker: "harness: null",
    refused: ["invalid", `${MAKER}.harness`],
  },
  {
    name: "a default harness without model",
    defaults: "{harness: {type: cli}}",
    refused: ["invalid", `${DEFAULTS}.harness`],
  },
  {
    name: "a default harness without type",
    defaults: "{harness: {model: hm}}",
    refused: ["invalid", `${DEFAULTS}.harness`],
  },
  {
    name: "a default harness whose type is null",
    defaults: "{harness: {type: null, model: hm}}",
    refused: ["invalid", `${DEFAULTS}.harness.type`],
  },
  {
    name: "a default harness whose model is null",
    defaults: "{harness: {type: cli, model: null}}",
    refused: ["invalid", `${DEFAULTS}.harness.model`],
  },
  {
    name: "a default harness without type or model, which every worker replaces",
    defaults: "{harness: {reasoningLevel: low}}",
    lead: "model: a",
    maker: "model: w",
    refused: ["invalid", `${DEFAULTS}.harness`],
  },
  {
    name: "a default model of null",
    defaults: "{model: null}",
    refused: ["invalid", `${DEFAULTS}.model`],
  },
  {
    name: "a default with both a model and a harness",
    defaults: "{model: m, harness: {type: cli, model: hm}}",
    refused: ["invalid", DEFAULTS],
  },
  {
    name: "a worker with both a model and a harness",
    maker: "model: w\nharness: {type: codex, model: g}",
    refused: ["invalid", MAKER],
  },
  {
    name: "a default with neither, when every worker declares its own",
    defaults: "{}",
    lead: "harness: {type: cli, model: hm}",
    maker: "model: w",
    model: "w",
    settings: NONE,
  },
  {
    name: "a default with neither, when a worker declares none",
    defaults: "{}",
    lead: "model: a",
    refused: ["invalid", MAKER],
  },
  { name: "no workerDefaults", defaults: null, refused: ["invalid", "factory.yaml"] },
  {
    name: "agentDefaults in place of workerDefaults",
    root: "agentDefaults: {model: m}\n",
    defaults: null,
    refused: ["unsupported", "factory.yaml.agentDefaults"],
  },
  {
    name: "a default model that names a router",
    defaults: '{model: "router:team/fast"}',
    refused: ["unsupported", `${DEFAULTS}.model`],
  },
  {
    name: "a worker model that names a router",
    maker: 'model: "router:team/fast"',
    refused: ["unsupported", `${MAKER}.model`],
  },
  {
    name: "a harness model that names a router",
    maker: 'harness: {type: codex, model: "router:team/fast"}',
    refused: ["unsupported", `${MAKER}.harness.model`],
  },
  {
    name: "a default harness model that names a router",
    defaults: '{harness: {type: cli, model: "router:team/fast"}}',
    refused: ["unsupported", `${DEFAULTS}.harness.model`],
  },
  // Root fields the profile leaves out.
  {
    name: "codeForges",
    root: "codeForges: [github]\n",
    refused: ["unsupported", "factory.yaml.codeForges"],
  },
  {
    name: "cloudProviders",
    root: "cloudProviders: {}\n",
    refused: ["unsupported", "factory.yaml.cloudProviders"],
  },
  {
    name: "integrations",
    root: "integrations: [{type: slack}]\n",
    refused: ["unsupported", "factory.yaml.integrations"],
  },
  {
    name: "scorerDefaults",
    root: "scorerDefaults: {model: s}\n",
    refused: ["unsupported", "factory.yaml.scorerDefaults"],
  },
  // Runner.
  {
    name: "a default runner whose file is there",
    defaults: "{model: m, runner: box}",
    runner: "file",
    model: "m",
    settings: { ...NONE, runner: "box" },
  },
  {
    name: "a worker runner replaces the default runner",
    defaults: "{model: m, runner: box}",
    maker: "runner: box",
    runner: "file",
    model: "m",
    settings: { ...NONE, runner: "box" },
  },
  {
    name: "a worker runner of null inherits",
    defaults: "{model: m, runner: box}",
    maker: "runner: null",
    runner: "file",
    model: "m",
    settings: { ...NONE, runner: "box" },
  },
  {
    name: "a default runner of null is none",
    defaults: "{model: m, runner: null}",
    model: "m",
    settings: NONE,
  },
  {
    name: "a runner file holding text that is not YAML",
    maker: "runner: box",
    runner: "text that is not YAML",
    model: "m",
    settings: { ...NONE, runner: "box" },
  },
  {
    name: "a default runner that is missing",
    defaults: "{model: m, runner: box}",
    refused: ["invalid", `${DEFAULTS}.runner`],
  },
  {
    name: "a default runner that is missing, though every worker names another",
    defaults: "{model: m, runner: gone}",
    lead: "runner: box",
    maker: "runner: box",
    runner: "file",
    refused: ["invalid", `${DEFAULTS}.runner`],
  },
  {
    name: "a worker runner that is missing",
    maker: "runner: box",
    refused: ["invalid", `${MAKER}.runner`],
  },
  {
    name: "a runner that is a directory",
    maker: "runner: box",
    runner: "a directory",
    refused: ["invalid", `${MAKER}.runner`],
  },
  {
    name: "a runner named only box.yml",
    maker: "runner: box",
    runner: "a file named box.yml",
    refused: ["invalid", `${MAKER}.runner`],
  },
  {
    name: "a runner that is a link to a file",
    maker: "runner: box",
    runner: "a link to a file",
    refused: ["invalid", `${MAKER}.runner`],
  },
  {
    name: "a runner under a linked runners directory",
    maker: "runner: box",
    runner: "a linked runners directory",
    refused: ["invalid", `${MAKER}.runner`],
  },
  {
    name: "a runner reference with a slash",
    maker: "runner: team/box",
    refused: ["unsupported", `${MAKER}.runner`],
  },
  // Secrets.
  {
    name: "root secrets where workerDefaults declares none",
    root: "secrets: [A, B]\n",
    model: "m",
    settings: { ...NONE, secrets: ["A", "B"] },
  },
  {
    name: "default secrets replace the root's",
    root: "secrets: [A, B]\n",
    defaults: "{model: m, secrets: [C]}",
    model: "m",
    settings: { ...NONE, secrets: ["C"] },
  },
  {
    name: "default secrets of [] are declared: no fallback to the root",
    root: "secrets: [A, B]\n",
    defaults: "{model: m, secrets: []}",
    model: "m",
    settings: NONE,
  },
  {
    name: "worker secrets replace whole, keeping order and repetitions",
    root: "secrets: [A, B]\n",
    defaults: "{model: m, secrets: [C]}",
    maker: "secrets: [Z, D, Z]",
    model: "m",
    settings: { ...NONE, secrets: ["Z", "D", "Z"] },
  },
  {
    name: "worker secrets of [] replace the default's",
    defaults: "{model: m, secrets: [C]}",
    maker: "secrets: []",
    model: "m",
    settings: NONE,
  },
  {
    name: "worker secrets of null",
    maker: "secrets: null",
    refused: ["invalid", `${MAKER}.secrets`],
  },
  {
    name: "root secrets of null",
    root: "secrets: null\n",
    refused: ["invalid", "factory.yaml.secrets"],
  },
  {
    name: "a root secret given twice",
    root: "secrets: [A, A]\n",
    refused: ["invalid", "factory.yaml.secrets"],
  },
  // MCP servers.
  {
    name: "root mcpServers where workerDefaults declares none",
    root: "mcpServers: {files: {command: serve, args: [--all], env: {DEPTH: '2'}}}\n",
    model: "m",
    settings: {
      ...NONE,
      mcpServers: { files: { command: "serve", args: ["--all"], env: { DEPTH: "2" } } },
    },
  },
  {
    name: "default mcpServers replace the root's whole",
    root: "mcpServers: {files: {command: serve}}\n",
    defaults: '{model: m, mcpServers: {web: {url: "https://example.com/mcp"}}}',
    model: "m",
    settings: { ...NONE, mcpServers: { web: { url: "https://example.com/mcp" } } },
  },
  {
    name: "default mcpServers of {} are declared: no fallback to the root",
    root: "mcpServers: {files: {command: serve}}\n",
    defaults: "{model: m, mcpServers: {}}",
    model: "m",
    settings: NONE,
  },
  {
    name: "worker mcpServers replace the default's whole, with a header named x-key kept",
    defaults: "{model: m, mcpServers: {files: {command: serve}}}",
    maker: 'mcpServers: {web: {url: "https://example.com/mcp", headers: {x-key: k}}}',
    model: "m",
    settings: {
      ...NONE,
      mcpServers: { web: { url: "https://example.com/mcp", headers: { "x-key": "k" } } },
    },
  },
  {
    name: "worker mcpServers of {} replace the default's",
    defaults: "{model: m, mcpServers: {files: {command: serve}}}",
    maker: "mcpServers: {}",
    model: "m",
    settings: NONE,
  },
  {
    name: "worker mcpServers of null",
    maker: "mcpServers: null",
    refused: ["invalid", `${MAKER}.mcpServers`],
  },
  {
    name: "an extension key on an MCP server is handed on",
    root: "mcpServers: {files: {command: serve, x-note: hi}}\n",
    model: "m",
    settings: { ...NONE, mcpServers: { files: { command: "serve", "x-note": "hi" } } },
  },
  // Hooks.
  {
    name: "default hooks without a worker list",
    defaults: "{model: m, hooks: [{format: cursor, path: /a}]}",
    model: "m",
    settings: { ...NONE, hooks: [{ format: "cursor", path: "/a" }] },
  },
  {
    name: "worker hooks replace the default's",
    defaults: "{model: m, hooks: [{format: cursor, path: /a}]}",
    maker: "hooks: [{format: cursor, path: /b, strict: true, onAsk: fail_run}]",
    model: "m",
    settings: {
      ...NONE,
      hooks: [{ format: "cursor", path: "/b", strict: true, onAsk: "fail_run" }],
    },
  },
  {
    name: "worker hooks of [] replace the default's",
    defaults: "{model: m, hooks: [{format: cursor, path: /a}]}",
    maker: "hooks: []",
    model: "m",
    settings: NONE,
  },
  {
    name: "the root list alone",
    root: "hooks: [{format: cursor, path: /r}]\n",
    model: "m",
    settings: { ...NONE, hooks: [{ format: "cursor", path: "/r" }] },
  },
  {
    name: "the root list is appended to the default's",
    root: "hooks: [{format: cursor, path: /r}]\n",
    defaults: "{model: m, hooks: [{format: cursor, path: /a}]}",
    model: "m",
    settings: {
      ...NONE,
      hooks: [
        { format: "cursor", path: "/a" },
        { format: "cursor", path: "/r" },
      ],
    },
  },
  {
    name: "the root list is appended to the worker's, an equal entry twice",
    root: "hooks: [{format: cursor, path: /r}]\n",
    defaults: "{model: m, hooks: [{format: cursor, path: /a}]}",
    maker: "hooks: [{format: cursor, path: /b}, {format: cursor, path: /r}]",
    model: "m",
    settings: {
      ...NONE,
      hooks: [
        { format: "cursor", path: "/b" },
        { format: "cursor", path: "/r" },
        { format: "cursor", path: "/r" },
      ],
    },
  },
  {
    name: "the root list stays when the worker declares []",
    root: "hooks: [{format: cursor, path: /r}]\n",
    defaults: "{model: m, hooks: [{format: cursor, path: /a}]}",
    maker: "hooks: []",
    model: "m",
    settings: { ...NONE, hooks: [{ format: "cursor", path: "/r" }] },
  },
  {
    name: "a hook source in a declared repository, with a path nothing here judges",
    maker:
      "hooks: [{format: other, path: ../up, repository: {owner: acme, name: tools}, allowDeferred: true}]",
    model: "m",
    settings: {
      ...NONE,
      hooks: [
        {
          format: "other",
          path: "../up",
          repository: { owner: "acme", name: "tools" },
          allowDeferred: true,
        },
      ],
    },
  },
  {
    name: "a hook source in a repository the factory does not declare",
    root: "hooks: [{format: cursor, path: hooks, repository: {owner: acme, name: other}}]\n",
    refused: ["invalid", "factory.yaml.hooks.0.repository"],
  },
  {
    name: "a default hook source in an undeclared repository, though the worker replaces the list",
    defaults:
      "{model: m, hooks: [{format: cursor, path: hooks, repository: {owner: else, name: tools}}]}",
    lead: "hooks: []",
    maker: "hooks: []",
    refused: ["invalid", `${DEFAULTS}.hooks.0.repository`],
  },
  {
    name: "a hook source with a code forge",
    maker:
      "hooks: [{format: cursor, path: hooks, repository: {owner: acme, name: tools, codeForge: github}}]",
    refused: ["unsupported", `${MAKER}.hooks.0.repository.codeForge`],
  },
  {
    name: "extension keys on a hook source and on its repository are handed on",
    maker:
      "hooks: [{format: cursor, path: /a, x-note: hi, repository: {owner: acme, name: tools, x-branch: main}}]",
    model: "m",
    settings: {
      ...NONE,
      hooks: [
        {
          format: "cursor",
          path: "/a",
          "x-note": "hi",
          repository: { owner: "acme", name: "tools", "x-branch": "main" },
        },
      ],
    },
  },
  {
    name: "extension keys on a harness and on its auth are handed on",
    maker:
      "harness: {type: codex, model: g, x-tier: fast, auth: {source: environment, x-scope: ci}}",
    model: "g",
    settings: {
      ...NONE,
      harness: {
        type: "codex",
        model: "g",
        reasoningLevel: null,
        auth: { source: "environment", "x-scope": "ci" },
        "x-tier": "fast",
      },
    },
  },
  {
    name: "an extension key on a default harness is handed on",
    defaults: "{harness: {type: cli, model: hm, x-tier: {level: 2}}}",
    model: "hm",
    settings: {
      ...NONE,
      harness: {
        type: "cli",
        model: "hm",
        reasoningLevel: null,
        auth: null,
        "x-tier": { level: 2 },
      },
    },
  },
  {
    name: "an extension key on a network policy is handed on",
    root: "networkPolicy: {allowedHosts: [example.com], x-mode: audit}\n",
    model: "m",
    settings: { ...NONE, networkPolicy: { allowedHosts: ["example.com"], "x-mode": "audit" } },
  },
  {
    name: "an extension key on the worker itself",
    maker: "x-note: hi",
    refused: ["unsupported", `${MAKER}.x-note`],
  },
  {
    name: "an extension key on workerDefaults",
    defaults: "{model: m, x-note: hi}",
    refused: ["unsupported", `${DEFAULTS}.x-note`],
  },
  { name: "worker hooks of null", maker: "hooks: null", refused: ["invalid", `${MAKER}.hooks`] },
  // requiredRepos.
  {
    name: "requiredRepos that name a declared repository are not handed on",
    maker: "requiredRepos: [{owner: acme, name: tools}]",
    model: "m",
    settings: NONE,
  },
  {
    name: "requiredRepos that name no declared repository",
    maker: "requiredRepos: [{owner: acme, name: tools}, {owner: acme, name: other}]",
    refused: ["invalid", `${MAKER}.requiredRepos.1`],
  },
  {
    name: "an extension key on a requiredRepos entry",
    maker:
      "requiredRepos: [{owner: acme, name: tools}, {owner: acme, name: tools, x-branch: main}]",
    refused: ["unsupported", `${MAKER}.requiredRepos.1.x-branch`],
  },
  {
    name: "requiredRepos with a code forge",
    maker: "requiredRepos: [{owner: acme, name: tools, codeForge: github}]",
    refused: ["unsupported", `${MAKER}.requiredRepos.0.codeForge`],
  },
  // Network policy.
  {
    name: "the root network policy reaches a worker",
    root: "networkPolicy: {allowedHosts: [example.com], deniedHosts: [10.0.0.1]}\n",
    model: "m",
    settings: {
      ...NONE,
      networkPolicy: { allowedHosts: ["example.com"], deniedHosts: ["10.0.0.1"] },
    },
  },
  {
    name: "a root network policy of {} is declared",
    root: "networkPolicy: {}\n",
    model: "m",
    settings: { ...NONE, networkPolicy: {} },
  },
  {
    name: "a root network policy of null is none",
    root: "networkPolicy: null\n",
    model: "m",
    settings: NONE,
  },
  {
    name: "a worker network policy of {} replaces the root's",
    root: "networkPolicy: {allowedHosts: [example.com]}\n",
    maker: "networkPolicy: {}",
    model: "m",
    settings: { ...NONE, networkPolicy: {} },
  },
  {
    name: "a worker network policy of null inherits the root's",
    root: "networkPolicy: {allowedHosts: [example.com]}\n",
    maker: "networkPolicy: null",
    model: "m",
    settings: { ...NONE, networkPolicy: { allowedHosts: ["example.com"] } },
  },
  {
    name: "a network policy in workerDefaults",
    defaults: "{model: m, networkPolicy: {}}",
    refused: ["invalid", DEFAULTS],
  },
  // Every field at once, each from the level the rule names.
  {
    name: "every setting at once",
    root: "secrets: [A]\nmcpServers: {files: {command: serve}}\nhooks: [{format: cursor, path: /r}]\nnetworkPolicy: {deniedHosts: [example.com]}\n",
    defaults: `{harness: {type: cli, model: hm}, runner: box, hooks: [{format: cursor, path: /a}]}`,
    maker: "secrets: [B]",
    runner: "file",
    model: "hm",
    settings: {
      harness: { type: "cli", model: "hm", reasoningLevel: null, auth: null },
      runner: "box",
      secrets: ["B"],
      mcpServers: { files: { command: "serve" } },
      hooks: [
        { format: "cursor", path: "/a" },
        { format: "cursor", path: "/r" },
      ],
      networkPolicy: { deniedHosts: ["example.com"] },
    },
  },
];

for (const row of ROWS) {
  const outcome = row.refused === undefined ? "compiles" : `is ${row.refused[0]}`;
  await test(`settings: ${row.name} ${outcome}`, async () => {
    const { root = "", defaults = "{model: m}", lead = "", maker = "" } = row;
    const workers = {
      lead: `---\nworkerRole: foreman\n${lead}\n---\nLead.\n`,
      maker: `---\n${maker}\n---\nMake.\n`,
    };
    const dir = await factory(await scratch(), tree(root, defaults), workers);
    if (row.runner !== undefined) await RUNNERS[row.runner]?.(dir);
    if (row.refused === undefined) {
      const { workers: bound } = await compile(dir);
      const { model, settings } = bound.maker ?? {};
      assert.deepEqual({ model, settings }, { model: row.model, settings: row.settings });
      // Settings are stored in the order PROFILE.md names them.
      const names = ["harness", "runner", "secrets", "mcpServers", "hooks", "networkPolicy"];
      assert.deepEqual(Object.keys(settings ?? {}), names);
      return;
    }
    const [code, path] = row.refused;
    await assert.rejects(compile(dir), (error) => {
      assert.deepEqual([Object(error).code, Object(error).path], [code, path], String(error));
      return true;
    });
  });
}

await test("settings: every worker is resolved, also one the blueprint does not name", async () => {
  const workers = {
    lead: "---\nworkerRole: foreman\nsecrets: [L]\n---\nLead.\n",
    maker: "---\n---\nMake.\n",
    spare: "---\nmodel: s\nnetworkPolicy: {}\n---\nSpare.\n",
  };
  const dir = await factory(await scratch(), tree("secrets: [A]\n", "{model: m}"), workers);
  const { workers: bound } = await compile(dir);
  assert.deepEqual(bound, {
    lead: { system: "Lead.\n", model: "m", settings: { ...NONE, secrets: ["L"] } },
    maker: { system: "Make.\n", model: "m", settings: { ...NONE, secrets: ["A"] } },
    spare: {
      system: "Spare.\n",
      model: "s",
      settings: { ...NONE, secrets: ["A"], networkPolicy: {} },
    },
  });
});

await test("settings: a worker the blueprint does not name is still validated", async () => {
  const workers = {
    lead: "---\nworkerRole: foreman\n---\nLead.\n",
    maker: "---\n---\nMake.\n",
    spare: "---\nrunner: gone\n---\nSpare.\n",
  };
  const dir = await factory(await scratch(), tree("", "{model: m}"), workers);
  await assert.rejects(compile(dir), (error) => {
    assert.deepEqual(
      [Object(error).code, Object(error).path],
      ["invalid", "workers/spare/worker.md.runner"],
    );
    return true;
  });
});
