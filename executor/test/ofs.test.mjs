import { strict as assert } from "node:assert";
import { chmod, mkdir, readdir, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { compile } from "../src/ofs/index.mjs";
import { EXTENSION, FACTORIES, factory, refusal, scratch, UNIX } from "./support.mjs";

const BASE = FACTORIES.checked;
const SECOND_FOREMAN = { maker: "---\nworkerRole: foreman\n---\nAlso leads.\n" };

// Put this value under an extension key of a harness, which is handed on as it is written.
/** @param {string} yaml @param {string} value @returns {string} */
const handedOn = (yaml, value) =>
  yaml.replace("{model: local}", `{harness: {type: cli, model: m, x-tier: ${value}}}`);

/** @param {FaultCode} code @param {string} path @returns {(error: unknown) => boolean} */
const refusedAt = (code, path) => (error) => {
  assert.equal(Object(error).path, path, String(error));
  return refusal(code)(error);
};

// Each row changes the accepted base factory in one way and names the refusal it must get and
// the place it must name.
/** @type {[string, FaultCode, string, (yaml: string) => string, Record<string, string>?][]} */
const REFUSED = [
  ["a written null in place of the mapping", "invalid", "factory.yaml", () => "null\n"],
  ["a duplicate key", "invalid", "factory.yaml", (y) => `${y}name: again\n`],
  [
    "an extension on start",
    "unsupported",
    "factory.yaml.blueprint.start.x-a",
    (y) => y.replace("start: {to: make}", "start: {to: make, x-a: 1}"),
  ],
  [
    "an extension on an edge",
    "unsupported",
    "factory.yaml.blueprint.stages.show.to.0.x-a",
    (y) => y.replace("answered redo.}", "answered redo., x-a: 1}"),
  ],
  [
    "an extension on an edge of start",
    "unsupported",
    "factory.yaml.blueprint.start.to.0.x-a",
    (y) => y.replace("{to: make}", "{to: [{stage: make, when: It is clear., x-a: 1}]}"),
  ],
  [
    "an extension on a gate",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.review.x-a",
    (y) => y.replace("go | redo}", "go | redo, x-a: 1}"),
  ],
  [
    "a stage repeated through an alias key",
    "invalid",
    "factory.yaml",
    (y) =>
      y
        .replace("    make:", "    &s make:")
        .replace(
          "    show:\n",
          "    *s :\n      worker: lead\n      prompt: Other.\n      to: show\n    show:\n",
        ),
  ],
  [
    "a gate repeated through an alias key",
    "invalid",
    "factory.yaml",
    (y) =>
      y.replace(
        "review: {prompt: Good?, outputs: go | redo}",
        "&g review: {prompt: First?, outputs: go | redo}\n        *g : {prompt: Second?, outputs: go | redo}",
      ),
  ],
  ["a key that is a list", "invalid", "factory.yaml", (y) => `${y}? [a, b]\n: c\n`],
  [
    "null and the empty text as keys of one mapping",
    "invalid",
    "factory.yaml",
    (y) => handedOn(y, '{~: a, "": b}'),
  ],
  [
    "a list as a key of a value handed on",
    "invalid",
    "factory.yaml",
    (y) => handedOn(y, "{? [a, b] : c}"),
  ],
  [
    "an alias without an anchor as a key",
    "invalid",
    "factory.yaml",
    (y) => handedOn(y, "{*nope : a}"),
  ],
  [
    "a shared worker staffing a stage",
    "unsupported",
    "factory.yaml.blueprint.stages.make.worker",
    (y) => y.replace("worker: maker", "worker: warp/core/task-worker@1.0.0"),
  ],
  [
    "a shared foreman staffing the root",
    "unsupported",
    "factory.yaml.blueprint.worker",
    (y) => y.replace("  worker: lead\n  start", "  worker: warp/core/foreman@1.0.0\n  start"),
  ],
  ["a second YAML document", "invalid", "factory.yaml", (y) => `${y}---\nname: other\n`],
  ["a sequence at the root", "invalid", "factory.yaml", () => "- one\n"],
  [
    "a missing schemaVersion",
    "invalid",
    "factory.yaml",
    (y) => y.replace('schemaVersion: "0.2.0"\n', ""),
  ],
  [
    "another schemaVersion",
    "unsupported",
    "factory.yaml.schemaVersion",
    (y) => y.replace("0.2.0", "0.3.0"),
  ],
  [
    "a stage description",
    "unsupported",
    "factory.yaml.blueprint.stages.show.description",
    (y) => y.replace("prompt: Show it.", "prompt: Show it.\n      description: Shows."),
  ],
  ["an unknown root field", "invalid", "factory.yaml", (y) => `${y}colour: red\n`],
  [
    "an unknown extension at the root",
    "unsupported",
    "factory.yaml.x-vendor",
    (y) => `${y}x-vendor: {a: 1}\n`,
  ],
  [
    "an unknown extension on a stage",
    "unsupported",
    "factory.yaml.blueprint.stages.show.x-note",
    (y) => y.replace("prompt: Show it.", "prompt: Show it.\n      x-note: hi"),
  ],
  [
    "a code forge on a repository",
    "unsupported",
    "factory.yaml.repositories.0.codeForge",
    (y) => y.replace("name: tools", "name: tools, codeForge: hub"),
  ],
  [
    "a missing blueprint",
    "unsupported",
    "factory.yaml",
    (y) => y.slice(0, y.indexOf("blueprint:")),
  ],
  [
    "a shared blueprint",
    "unsupported",
    "factory.yaml.blueprint.extends",
    (y) => `${y.slice(0, y.indexOf("blueprint:"))}blueprint: {extends: warp/core@^1}\n`,
  ],
  [
    "a prompt file that is absent",
    "invalid",
    "factory.yaml.blueprint.stages.show.prompt",
    (y) => y.replace("prompt: Show it.", "prompt: {file: stages/show.md}"),
  ],
  [
    "a prompt file outside the factory",
    "invalid",
    "factory.yaml.blueprint.stages.show.prompt",
    (y) => y.replace("prompt: Show it.", "prompt: {file: ../outside.md}"),
  ],
  [
    "a prompt file with an extension key",
    "unsupported",
    "factory.yaml.blueprint.stages.show.prompt.x-as",
    (y) => y.replace("prompt: Show it.", "prompt: {file: factory.yaml, x-as: text}"),
  ],
  [
    "a prompt file with a parameter",
    "invalid",
    "factory.yaml.blueprint.stages.show.prompt",
    (y) => y.replace("prompt: Show it.", "prompt: {file: factory.yaml, params: {a: b}}"),
  ],
  [
    "a display name",
    "unsupported",
    "factory.yaml.blueprint.stages.show.displayName",
    (y) => y.replace("prompt: Show it.", "prompt: Show it.\n      displayName: Show"),
  ],
  [
    "a nested scope that keeps the check of the leaf it was",
    "unsupported",
    `factory.yaml.blueprint.stages.make.${EXTENSION}`,
    (y) =>
      y.replace(
        "prompt: Make it.",
        "start: {to: inner}\n      stages: {inner: {worker: lead, prompt: In., to: end}}",
      ),
  ],
  [
    "a nested scope with the foreman inside",
    "invalid",
    "factory.yaml.blueprint.stages.make.stages.inner.worker",
    (y) =>
      y.replace(
        `prompt: Make it.\n      ${EXTENSION}: {check: sound}`,
        "start: {to: inner}\n      stages: {inner: {worker: lead, prompt: In., to: end}}",
      ),
  ],
  [
    "a stage without a worker",
    "invalid",
    "factory.yaml.blueprint.stages.make",
    (y) => y.replace("      worker: maker\n", ""),
  ],
  [
    "an edge without its condition",
    "invalid",
    "factory.yaml.blueprint.stages.show.to.1",
    (y) => y.replace(", when: The reviewer answered go.", ""),
  ],
  [
    "a stage without to",
    "invalid",
    "factory.yaml.blueprint.stages.make",
    (y) => y.replace("      to: show\n", ""),
  ],
  [
    "a reserved stage name",
    "invalid",
    "factory.yaml.blueprint.stages",
    (y) => y.replaceAll("show", "foreman"),
  ],
  [
    "an empty extension",
    "unsupported",
    `factory.yaml.blueprint.stages.make.${EXTENSION}`,
    (y) => y.replace(`${EXTENSION}: {check: sound}`, `${EXTENSION}:`),
  ],
  [
    "the extension as a bare name",
    "unsupported",
    `factory.yaml.blueprint.stages.make.${EXTENSION}`,
    (y) => y.replace("{check: sound}", "sound"),
  ],
  [
    "an alias without an anchor",
    "invalid",
    "factory.yaml",
    (y) => y.replace("name: sample", "name: *nope"),
  ],
  [
    "the extension with an argument",
    "unsupported",
    `factory.yaml.blueprint.stages.make.${EXTENSION}`,
    (y) => y.replace("{check: sound}", "{check: sound, args: [1]}"),
  ],
  [
    "the extension with a blank name",
    "unsupported",
    `factory.yaml.blueprint.stages.make.${EXTENSION}`,
    (y) => y.replace("{check: sound}", '{check: " "}'),
  ],
  [
    "the extension with code instead of a name",
    "unsupported",
    `factory.yaml.blueprint.stages.make.${EXTENSION}`,
    (y) => y.replace("{check: sound}", "{run: rm}"),
  ],
  [
    "a gate answer in prose",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.review.outputs",
    (y) => y.replace("go | redo", "Say go or redo"),
  ],
  [
    "gate words without spaces",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.review.outputs",
    (y) => y.replace("go | redo", "go|redo"),
  ],
  [
    "a gate word in capitals",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.review.outputs",
    (y) => y.replace("go | redo", "Go | redo"),
  ],
  [
    "a repeated gate word",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.review.outputs",
    (y) => y.replace("go | redo", "go | go"),
  ],
  [
    "a gate name that is a whole number",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.7",
    (y) => y.replace("review:", "7:"),
  ],
  [
    "a gate name of two digits",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.10",
    (y) => y.replace("review:", "10:"),
  ],
  [
    "a gate named __proto__",
    "unsupported",
    "factory.yaml.blueprint.stages.show.gates.__proto__",
    (y) => y.replace("review:", "__proto__:"),
  ],
  [
    "a stage named __proto__",
    "unsupported",
    "factory.yaml.blueprint.stages.__proto__",
    (y) => y.replaceAll("show", "__proto__"),
  ],
  [
    "an edge to a stage that is absent",
    "invalid",
    "factory.yaml.blueprint.stages.make.to",
    (y) => y.replace("to: show", "to: nowhere"),
  ],
  [
    "a start edge to end",
    "invalid",
    "factory.yaml.blueprint.start.to",
    (y) => y.replace("start: {to: make}", "start: {to: end}"),
  ],
  [
    "an end that start cannot reach",
    "invalid",
    "factory.yaml.blueprint.start.to",
    (y) => y.replace("stage: end", "stage: show"),
  ],
  [
    "a stage worker without a directory",
    "invalid",
    "factory.yaml.blueprint.stages.make.worker",
    (y) => y.replace("worker: maker", "worker: ghost"),
  ],
  [
    "a worker name that escapes the tree",
    "unsupported",
    "factory.yaml.blueprint.stages.make.worker",
    (y) => y.replace("worker: maker", "worker: ../lead"),
  ],
  [
    "a stage staffed through a path to a worker",
    "unsupported",
    "factory.yaml.blueprint.stages.make.worker",
    (y) => y.replace("worker: maker", "worker: ../workers/maker"),
  ],
  [
    "a root scope staffed by another worker",
    "invalid",
    "factory.yaml.blueprint.worker",
    (y) => y.replace("  worker: lead\n  start", "  worker: maker\n  start"),
  ],
  ["two foremen", "invalid", "workers", (y) => y, SECOND_FOREMAN],
  [
    "no foreman",
    "invalid",
    "workers",
    (y) => y,
    { lead: "---\nworkerRole: review\n---\nReviews.\n" },
  ],
  [
    "a worker file without frontmatter",
    "invalid",
    "workers/maker/worker.md",
    (y) => y,
    { maker: "Make it well.\n" },
  ],
  [
    "a frontmatter without its first fence",
    "invalid",
    "workers/maker/worker.md",
    (y) => y,
    { maker: "description: x\n---\nMake it.\n" },
  ],
  [
    "a first fence that is indented",
    "invalid",
    "workers/maker/worker.md",
    (y) => y,
    { maker: " ---\ndescription: x\n---\nMake it.\n" },
  ],
  [
    "a frontmatter and no more",
    "invalid",
    "workers/maker/worker.md",
    (y) => y,
    { maker: "---\ndescription: x\n" },
  ],
  [
    "an unclosed frontmatter",
    "invalid",
    "workers/maker/worker.md",
    (y) => y,
    { maker: "---\ndescription: x\nMake it.\n" },
  ],
  [
    "an unknown worker field",
    "invalid",
    "workers/maker/worker.md",
    (y) => y,
    { maker: "---\nmood: good\n---\nMake.\n" },
  ],
  [
    "a worker spawn list",
    "unsupported",
    "workers/maker/worker.md.spawnableBy",
    (y) => y,
    { maker: "---\nspawnableBy: [lead]\n---\nMake.\n" },
  ],
  [
    "a shared worker",
    "unsupported",
    "workers/maker/worker.md.extends",
    (y) => y,
    { maker: "---\nextends: warp/core/maker@1.0.0\n---\n" },
  ],
];

await test("the base factory compiles to plan data and nothing else", async () => {
  const { plan, workers, repositories } = await compile(await factory(await scratch(), BASE));
  assert.deepEqual(Object.keys(plan).toSorted(), ["stages", "start", "worker", "workspace"]);
  assert.deepEqual(plan.start, [{ stage: "make", when: null }]);
  assert.equal(plan.stages.make?.check, "sound");
  assert.equal(plan.workspace, true);
  assert.deepEqual(plan.stages.show?.gates, [
    { name: "review", prompt: "Good?", when: null, outputs: "go | redo" },
  ]);
  assert.deepEqual(repositories, [{ owner: "acme", name: "tools" }]);
  assert.deepEqual(workers.maker, {
    system: "Make it well.\n",
    model: "local",
    settings: {
      harness: null,
      runner: null,
      secrets: [],
      mcpServers: {},
      hooks: [],
      networkPolicy: null,
    },
  });
});

for (const [name, code, path, change, workers] of REFUSED) {
  await test(`${name} is ${code}`, async () => {
    const changed = change(BASE);
    if (workers === undefined) assert.notEqual(changed, BASE, "the row changes the factory");
    const dir = await factory(await scratch(), changed, workers);
    await assert.rejects(compile(dir), refusedAt(code, path));
  });
}

await test("a refusal by the schema names the field it is about", async () => {
  const root = await scratch();
  /** @type {[string, RegExp][]} */
  const rows = [
    [`${BASE}colour: red\n`, /\bcolour\b/],
    [BASE.replaceAll("show", "foreman"), /\bforeman\b/],
    [BASE.replace("      to: show\n", ""), /'to'/],
  ];
  for (const [yaml, named] of rows) {
    await assert.rejects(compile(await factory(root, yaml)), named);
  }
});

await test("a worker model overrides the default; null and omission inherit it", async () => {
  const workers = {
    maker: "---\nmodel: big\n---\nMake.\n",
    lead: "---\nworkerRole: foreman\nmodel: null\n---\nLead.\n",
  };
  const compiled = await compile(await factory(await scratch(), BASE, workers));
  assert.equal(compiled.workers.maker?.model, "big");
  assert.equal(compiled.workers.lead?.model, "local");
});

await test("worker files keep their raw body, with line endings normalised and empty frontmatter allowed", async () => {
  const workers = { maker: "---\r\n---\r\n# Title\r\n\r\n- *raw*\r\n" };
  const compiled = await compile(await factory(await scratch(), BASE, workers));
  assert.equal(compiled.workers.maker?.system, "# Title\n\n- *raw*\n");
  const old = { maker: "---\rmodel: big\r---\rMake.\r" };
  const { maker } = (await compile(await factory(await scratch(), BASE, old))).workers;
  assert.deepEqual([maker?.model, maker?.system], ["big", "Make.\n"]);
});

await test("a fence inside a text of the frontmatter does not close it", async () => {
  const maker = "---\ndescription: |\n  Before.\n  ---\n  After.\nmodel: big\n---\nMake.\n";
  const { workers } = await compile(await factory(await scratch(), BASE, { maker }));
  assert.deepEqual([workers.maker?.model, workers.maker?.system], ["big", "Make.\n"]);
});

await test("a root description is accepted and stays out of the plan", async () => {
  const compiled = await compile(
    await factory(await scratch(), `${BASE}description: A factory.\n`),
  );
  assert.doesNotMatch(JSON.stringify(compiled), /A factory/);
});

await test("gates keep their declared order", async () => {
  const yaml = BASE.replace(
    "review: {prompt: Good?, outputs: go | redo}",
    "zeta: {prompt: Z?, outputs: go | redo}\n        7th: {prompt: A?, when: Sometimes., outputs: ok}",
  );
  const { plan } = await compile(await factory(await scratch(), yaml));
  assert.deepEqual(
    plan.stages.show?.gates.map((gate) => [gate.name, gate.when]),
    [
      ["zeta", null],
      ["7th", "Sometimes."],
    ],
  );
});

await test("symbolic links in the tree are unsupported", async () => {
  const root = await scratch();
  const whole = await factory(root, BASE);
  const linkedWorker = await factory(root, BASE);
  await symlink(join(whole, "workers", "maker"), join(linkedWorker, "workers", "twin"));
  await assert.rejects(compile(linkedWorker), refusedAt("unsupported", "workers/twin"));
  // A whole file or directory of the tree that is moved elsewhere and linked back.
  for (const name of ["factory.yaml", "workers", "workers/maker/worker.md"]) {
    const linked = await factory(root, BASE);
    await rm(join(linked, name), { recursive: true });
    await symlink(join(whole, name), join(linked, name));
    await assert.rejects(compile(linked), refusedAt("unsupported", name));
  }
  const linkedRoot = join(root, "link");
  await symlink(whole, linkedRoot);
  await assert.rejects(compile(linkedRoot), refusedAt("unsupported", "."));
  await assert.rejects(compile(`${linkedRoot}/`), refusal("unsupported"), "with a trailing slash");
});

await test("other OFS resources are neither refused nor read, whatever they hold", async () => {
  const root = await scratch();
  const plain = await compile(await factory(root, BASE));
  const dir = await factory(root, BASE);
  const resources = "stages skills automations runners webhooks scorers benchmarks".split(" ");
  resources.push("workers/maker/skills");
  // Each is unreadable, so a compiler that opened one would fail on it.
  for (const resource of resources) {
    await mkdir(join(dir, resource));
    await writeFile(join(dir, resource, "broken.yaml"), "not: [closed");
    await chmod(join(dir, resource), 0o000);
  }
  try {
    assert.deepEqual(await compile(dir), plain);
  } finally {
    for (const resource of resources) await chmod(join(dir, resource), 0o755);
  }
});

const FILED = BASE.replace("prompt: Show it.", "prompt: {file: stages/show.md}");

await test("a prompt kept in a file is pinned as inline text would be", async () => {
  const root = await scratch();
  const text = "Show it.\n\n  Keep {{this}} and $THAT as they are. ✓\n";
  const dir = await factory(root, FILED);
  await mkdir(join(dir, "stages"));
  await writeFile(join(dir, "stages", "show.md"), text);
  const filed = await compile(dir);
  assert.deepEqual(
    filed,
    await compile(await factory(root, BASE.replace("Show it.", JSON.stringify(text)))),
  );
  assert.equal(filed.plan.stages.show?.prompt, text);
});

await test("a prompt file is a regular file with text, inside the factory and behind no link", async () => {
  const root = await scratch();
  await writeFile(join(root, "outside.md"), "Outside.");
  /** @type {Record<string, (dir: string) => Promise<unknown>>} */
  const wrong = {
    "an empty file": (dir) => writeFile(join(dir, "stages", "show.md"), ""),
    "a directory": (dir) => mkdir(join(dir, "stages", "show.md")),
    "a link to a file inside": (dir) =>
      symlink(join(dir, "factory.yaml"), join(dir, "stages", "show.md")),
    "a link to a file outside": (dir) =>
      symlink(join(root, "outside.md"), join(dir, "stages", "show.md")),
    "a file under a directory that is not there": (dir) => rmdir(join(dir, "stages")),
  };
  for (const [name, arrange] of Object.entries(wrong)) {
    const dir = await factory(root, FILED);
    await mkdir(join(dir, "stages"));
    await arrange(dir);
    await assert.rejects(compile(dir), refusal("invalid"), name);
  }
  const linked = await factory(root, FILED);
  await mkdir(join(linked, "prompts"));
  await writeFile(join(linked, "prompts", "show.md"), "Show it.");
  await symlink(join(linked, "prompts"), join(linked, "stages"));
  await assert.rejects(compile(linked), refusal("invalid"), "a file under a linked directory");
  // A path is judged as written, before any normalization: each of these would end at the file.
  const present = await factory(root, FILED);
  await mkdir(join(present, "stages"));
  await writeFile(join(present, "stages", "show.md"), "Show it.");
  await symlink(join(present, "workers"), join(present, "link"));
  assert.equal((await compile(present)).plan.stages.show?.prompt, "Show it.");
  for (const path of [
    `../${basename(present)}/stages/show.md`,
    "link/../stages/show.md",
    "stages/../stages/show.md",
    "workers/../stages/show.md",
    "stages/show.md/..",
  ]) {
    await writeFile(join(present, "factory.yaml"), FILED.replace("stages/show.md", path));
    await assert.rejects(compile(present), refusal("invalid"), path);
  }
  await writeFile(
    join(present, "factory.yaml"),
    FILED.replace("stages/show.md", "./stages/show.md"),
  );
  assert.equal((await compile(present)).plan.stages.show?.prompt, "Show it.", "a . segment stays");
  const full = await factory(root, BASE);
  const yaml = BASE.replace("prompt: Show it.", `prompt: {file: ${join(full, "factory.yaml")}}`);
  await writeFile(join(full, "factory.yaml"), yaml);
  await assert.rejects(compile(full), refusal("invalid"), "a path named in full");
});

await test("a directory without factory.yaml is invalid, and unrelated files are ignored", async () => {
  const root = await scratch();
  await assert.rejects(compile(root), refusedAt("invalid", "factory.yaml"));
  await assert.rejects(compile(join(root, "nowhere")), refusedAt("invalid", "."));
  const dir = await factory(root, BASE);
  await writeFile(join(dir, "README.md"), "notes");
  await writeFile(join(dir, "workers", "notes.txt"), "notes");
  await mkdir(join(dir, "workers", "notes"));
  assert.equal((await compile(dir)).plan.worker, "lead");
  assert.ok((await readdir(dir)).includes("README.md"));
});

await test("a path that cannot be read is refused by its cause", UNIX, async () => {
  const root = await scratch();
  // The worker spare is named by no stage, so only reading every worker finds the last one.
  const spare = { spare: "---\n---\nWait.\n" };
  for (const [locked, path] of [
    ["factory.yaml", "factory.yaml"],
    ["workers", "workers"],
    ["workers/spare", "workers/spare/worker.md"],
  ]) {
    const dir = await factory(root, BASE, spare);
    await chmod(join(dir, String(locked)), 0o000);
    try {
      await assert.rejects(compile(dir), (error) => {
        assert.match(String(error), /cannot be read \(EACCES\)/);
        return refusedAt("invalid", String(path))(error);
      });
    } finally {
      await chmod(join(dir, String(locked)), 0o755);
    }
  }
});

await test("keys that read as one name, such as true and 'true', are refused", async () => {
  const yaml = FACTORIES.checked.replace(
    "review: {prompt: Good?, outputs: go | redo}",
    "true: {prompt: First?, outputs: go | redo}\n        'true': {prompt: Second?, outputs: go | redo}",
  );
  assert.notEqual(yaml, FACTORIES.checked);
  await assert.rejects(compile(await factory(await scratch(), yaml)), (error) => {
    assert.match(String(error), /the key true is given twice/);
    return refusal("invalid")(error);
  });
});

await test("a worker whose model is null runs on the factory's default", async () => {
  const maker = "---\nmodel: null\n---\nMake it well.\n";
  const dir = await factory(await scratch(), BASE, { maker });
  assert.equal((await compile(dir)).workers.maker?.model, "local");
});

await test("the key of the extension is x-ofs, and the key it had is refused with a message that names it", async () => {
  assert.equal(EXTENSION, "x-ofs");
  const given = FACTORIES.gated.replace("prompt: Draft it.", "prompt: Draft it.\n      KEYS");
  const compiled = async (/** @type {string} */ keys) =>
    compile(await factory(await scratch(), given.replace("KEYS", keys)));
  assert.equal((await compiled("x-ofs: {check: sound}")).plan.stages.draft?.check, "sound");
  for (const keys of [
    "x-ref: {check: sound}",
    "x-ofs: {check: sound}\n      x-ref: {check: sound}",
  ]) {
    await assert.rejects(compiled(keys), (error) => {
      assert.equal(Object(error).path, "factory.yaml.blueprint.stages.draft.x-ref");
      assert.match(Object(error).message, /x-ofs/);
      return refusal("unsupported")(error);
    });
  }
});
