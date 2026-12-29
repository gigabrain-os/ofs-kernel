import { strict as assert } from "node:assert";
import { chmod, mkdir, readdir, rmdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { compile } from "../src/ofs/index.mjs";
import { FACTORIES, factory, refusal, scratch } from "./support.mjs";

const BASE = FACTORIES.checked;
const SECOND_FOREMAN = { maker: "---\nworkerRole: foreman\n---\nAlso leads.\n" };

// Each row changes the accepted base factory in one way and names the refusal it must get.
/** @type {[string, FaultCode, (yaml: string) => string, Record<string, string>?][]} */
const REFUSED = [
  ["a duplicate key", "invalid", (y) => `${y}name: again\n`],
  [
    "an extension on start",
    "unsupported",
    (y) => y.replace("start: {to: make}", "start: {to: make, x-a: 1}"),
  ],
  [
    "an extension on an edge",
    "unsupported",
    (y) => y.replace("answered redo.}", "answered redo., x-a: 1}"),
  ],
  ["an extension on a gate", "unsupported", (y) => y.replace("go | redo}", "go | redo, x-a: 1}")],
  [
    "a stage repeated through an alias key",
    "invalid",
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
    (y) =>
      y.replace(
        "review: {prompt: Good?, outputs: go | redo}",
        "&g review: {prompt: First?, outputs: go | redo}\n        *g : {prompt: Second?, outputs: go | redo}",
      ),
  ],
  ["a key that is a list", "invalid", (y) => `${y}? [a, b]\n: c\n`],
  ["null and the empty text as keys of one mapping", "invalid", (y) => `${y}~: a\n"": b\n`],
  [
    "a shared worker staffing a stage",
    "unsupported",
    (y) => y.replace("worker: maker", "worker: warp/core/task-worker@1.0.0"),
  ],
  [
    "a shared foreman staffing the root",
    "unsupported",
    (y) => y.replace("  worker: lead\n  start", "  worker: warp/core/foreman@1.0.0\n  start"),
  ],
  ["a second YAML document", "invalid", (y) => `${y}---\nname: other\n`],
  ["a sequence at the root", "invalid", () => "- one\n"],
  ["a missing schemaVersion", "invalid", (y) => y.replace('schemaVersion: "0.2.0"\n', "")],
  ["another schemaVersion", "unsupported", (y) => y.replace("0.2.0", "0.3.0")],
  [
    "a stage description",
    "unsupported",
    (y) => y.replace("prompt: Show it.", "prompt: Show it.\n      description: Shows."),
  ],
  ["an unknown root field", "invalid", (y) => `${y}colour: red\n`],
  ["an unknown extension at the root", "unsupported", (y) => `${y}x-vendor: {a: 1}\n`],
  [
    "an unknown extension on a stage",
    "unsupported",
    (y) => y.replace("prompt: Show it.", "prompt: Show it.\n      x-note: hi"),
  ],
  ["an empty hooks list", "unsupported", (y) => `${y}hooks: []\n`],
  ["a secrets list", "unsupported", (y) => `${y}secrets: [TOKEN]\n`],
  ["a network policy", "unsupported", (y) => `${y}networkPolicy: {}\n`],
  [
    "a code forge on a repository",
    "unsupported",
    (y) => y.replace("name: tools", "name: tools, codeForge: hub"),
  ],
  [
    "a harness instead of a model",
    "unsupported",
    (y) => y.replace("{model: local}", "{harness: {type: cli, model: m}}"),
  ],
  [
    "a default runner",
    "unsupported",
    (y) => y.replace("{model: local}", "{model: local, runner: box}"),
  ],
  ["a missing blueprint", "unsupported", (y) => y.slice(0, y.indexOf("blueprint:"))],
  [
    "a shared blueprint",
    "unsupported",
    (y) => `${y.slice(0, y.indexOf("blueprint:"))}blueprint: {extends: warp/core@^1}\n`,
  ],
  [
    "a prompt file that is absent",
    "invalid",
    (y) => y.replace("prompt: Show it.", "prompt: {file: stages/show.md}"),
  ],
  [
    "a prompt file outside the factory",
    "invalid",
    (y) => y.replace("prompt: Show it.", "prompt: {file: ../outside.md}"),
  ],
  [
    "a prompt file with an extension key",
    "unsupported",
    (y) => y.replace("prompt: Show it.", "prompt: {file: factory.yaml, x-as: text}"),
  ],
  [
    "a prompt file with a parameter",
    "invalid",
    (y) => y.replace("prompt: Show it.", "prompt: {file: factory.yaml, params: {a: b}}"),
  ],
  [
    "a display name",
    "unsupported",
    (y) => y.replace("prompt: Show it.", "prompt: Show it.\n      displayName: Show"),
  ],
  [
    "a nested scope",
    "unsupported",
    (y) =>
      y.replace(
        "prompt: Make it.",
        "start: {to: inner}\n      stages: {inner: {worker: lead, prompt: In., to: end}}",
      ),
  ],
  ["a stage without a worker", "invalid", (y) => y.replace("      worker: maker\n", "")],
  ["a stage without to", "invalid", (y) => y.replace("      to: show\n", "")],
  ["a reserved stage name", "invalid", (y) => y.replaceAll("show", "foreman")],
  ["an empty x-ref", "unsupported", (y) => y.replace("x-ref: {check: sound}", "x-ref:")],
  ["x-ref as a bare name", "unsupported", (y) => y.replace("{check: sound}", "sound")],
  ["an alias without an anchor", "invalid", (y) => y.replace("name: sample", "name: *nope")],
  [
    "x-ref with an argument",
    "unsupported",
    (y) => y.replace("{check: sound}", "{check: sound, args: [1]}"),
  ],
  [
    "x-ref with code instead of a name",
    "unsupported",
    (y) => y.replace("{check: sound}", "{run: rm}"),
  ],
  ["a gate answer in prose", "unsupported", (y) => y.replace("go | redo", "Say go or redo")],
  ["gate words without spaces", "unsupported", (y) => y.replace("go | redo", "go|redo")],
  ["a gate word in capitals", "unsupported", (y) => y.replace("go | redo", "Go | redo")],
  ["a repeated gate word", "unsupported", (y) => y.replace("go | redo", "go | go")],
  ["a gate name that is a whole number", "unsupported", (y) => y.replace("review:", "7:")],
  ["a gate named __proto__", "unsupported", (y) => y.replace("review:", "__proto__:")],
  ["a stage named __proto__", "unsupported", (y) => y.replaceAll("show", "__proto__")],
  ["an edge to a stage that is absent", "invalid", (y) => y.replace("to: show", "to: nowhere")],
  ["a start edge to end", "invalid", (y) => y.replace("start: {to: make}", "start: {to: end}")],
  ["an end that start cannot reach", "invalid", (y) => y.replace("stage: end", "stage: show")],
  [
    "a stage worker without a directory",
    "invalid",
    (y) => y.replace("worker: maker", "worker: ghost"),
  ],
  [
    "a worker name that escapes the tree",
    "invalid",
    (y) => y.replace("worker: maker", "worker: ../lead"),
  ],
  [
    "a stage staffed through a path to a worker",
    "invalid",
    (y) => y.replace("worker: maker", "worker: ../workers/maker"),
  ],
  [
    "a root scope staffed by another worker",
    "invalid",
    (y) => y.replace("  worker: lead\n  start", "  worker: maker\n  start"),
  ],
  ["two foremen", "invalid", (y) => y, SECOND_FOREMAN],
  ["no foreman", "invalid", (y) => y, { lead: "---\nworkerRole: review\n---\nReviews.\n" }],
  ["a worker file without frontmatter", "invalid", (y) => y, { maker: "Make it well.\n" }],
  ["an unclosed frontmatter", "invalid", (y) => y, { maker: "---\ndescription: x\nMake it.\n" }],
  ["an unknown worker field", "invalid", (y) => y, { maker: "---\nmood: good\n---\nMake.\n" }],
  ["a worker runner", "unsupported", (y) => y, { maker: "---\nrunner: box\n---\nMake.\n" }],
  [
    "a worker spawn list",
    "unsupported",
    (y) => y,
    { maker: "---\nspawnableBy: [lead]\n---\nMake.\n" },
  ],
  ["worker hooks", "unsupported", (y) => y, { maker: "---\nhooks: []\n---\nMake.\n" }],
  [
    "a shared worker",
    "unsupported",
    (y) => y,
    { maker: "---\nextends: warp/core/maker@1.0.0\n---\n" },
  ],
];

await test("the base factory compiles to plan data and nothing else", async (t) => {
  const { plan, workers, repositories } = await compile(await factory(await scratch(t), BASE));
  assert.deepEqual(Object.keys(plan).toSorted(), ["stages", "start", "worker", "workspace"]);
  assert.deepEqual(plan.start, [{ stage: "make", when: null }]);
  assert.equal(plan.stages.make?.check, "sound");
  assert.equal(plan.workspace, true);
  assert.deepEqual(plan.stages.show?.gates, [
    { name: "review", prompt: "Good?", when: null, outputs: "go | redo" },
  ]);
  assert.deepEqual(repositories, [{ owner: "acme", name: "tools" }]);
  assert.deepEqual(workers.maker, { system: "Make it well.\n", model: "local" });
});

for (const [name, code, change, workers] of REFUSED) {
  await test(`${name} is ${code}`, async (t) => {
    const changed = change(BASE);
    if (workers === undefined) assert.notEqual(changed, BASE, "the row changes the factory");
    await assert.rejects(compile(await factory(await scratch(t), changed, workers)), refusal(code));
  });
}

await test("a worker model overrides the default; null and omission inherit it", async (t) => {
  const workers = {
    maker: "---\nmodel: big\n---\nMake.\n",
    lead: "---\nworkerRole: foreman\nmodel: null\n---\nLead.\n",
  };
  const compiled = await compile(await factory(await scratch(t), BASE, workers));
  assert.equal(compiled.workers.maker?.model, "big");
  assert.equal(compiled.workers.lead?.model, "local");
});

await test("worker files keep their raw body, with line endings normalised and empty frontmatter allowed", async (t) => {
  const workers = { maker: "---\r\n---\r\n# Title\r\n\r\n- *raw*\r\n" };
  const compiled = await compile(await factory(await scratch(t), BASE, workers));
  assert.equal(compiled.workers.maker?.system, "# Title\n\n- *raw*\n");
});

await test("a root description is accepted and stays out of the plan", async (t) => {
  const compiled = await compile(
    await factory(await scratch(t), `${BASE}description: A factory.\n`),
  );
  assert.doesNotMatch(JSON.stringify(compiled), /A factory/);
});

await test("gates keep their declared order", async (t) => {
  const yaml = BASE.replace(
    "review: {prompt: Good?, outputs: go | redo}",
    "zeta: {prompt: Z?, outputs: go | redo}\n        alpha: {prompt: A?, when: Sometimes., outputs: ok}",
  );
  const { plan } = await compile(await factory(await scratch(t), yaml));
  assert.deepEqual(
    plan.stages.show?.gates.map((gate) => [gate.name, gate.when]),
    [
      ["zeta", null],
      ["alpha", "Sometimes."],
    ],
  );
});

await test("symbolic links in the tree are unsupported", async (t) => {
  const root = await scratch(t);
  const linkedWorker = await factory(root, BASE.replace("worker: maker", "worker: twin"));
  await symlink(join(linkedWorker, "workers", "maker"), join(linkedWorker, "workers", "twin"));
  await assert.rejects(compile(linkedWorker), refusal("unsupported"));
  const linkedRoot = join(root, "link");
  await symlink(await factory(root, BASE), linkedRoot);
  await assert.rejects(compile(linkedRoot), refusal("unsupported"));
  await assert.rejects(compile(`${linkedRoot}/`), refusal("unsupported"), "with a trailing slash");
});

await test("other OFS resources are neither refused nor read, whatever they hold", async (t) => {
  const root = await scratch(t);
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

await test("a worker the blueprint does not name is not read", async (t) => {
  const root = await scratch(t);
  const plain = await compile(await factory(root, BASE));
  const others = {
    second: "---\nworkerRole: foreman\n---\nAlso leads.\n",
    broken: "no frontmatter",
    remote: "---\nrunner: box\nspawnableBy: [lead]\n---\nRuns elsewhere.\n",
  };
  const dir = await factory(root, BASE, others);
  await symlink(join(dir, "workers", "maker"), join(dir, "workers", "twin"));
  assert.deepEqual(await compile(dir), plain);
  assert.deepEqual(Object.keys(plain.workers).toSorted(), ["lead", "maker"]);
});

const FILED = BASE.replace("prompt: Show it.", "prompt: {file: stages/show.md}");

await test("a prompt kept in a file is pinned as inline text would be", async (t) => {
  const root = await scratch(t);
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
  // Another way to the same file inside the root reads it too.
  const around = await factory(root, FILED.replace("stages/show.md", "./stages/../stages/show.md"));
  await mkdir(join(around, "stages"));
  await writeFile(join(around, "stages", "show.md"), text);
  assert.equal((await compile(around)).plan.stages.show?.prompt, text);
});

await test("a prompt file is a regular file with text, inside the factory and behind no link", async (t) => {
  const root = await scratch(t);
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
  const full = await factory(root, BASE);
  const yaml = BASE.replace("prompt: Show it.", `prompt: {file: ${join(full, "factory.yaml")}}`);
  await writeFile(join(full, "factory.yaml"), yaml);
  await assert.rejects(compile(full), refusal("invalid"), "a path named in full");
});

await test("a directory without factory.yaml is invalid, and unrelated files are ignored", async (t) => {
  const root = await scratch(t);
  await assert.rejects(compile(root), refusal("invalid"));
  const dir = await factory(root, BASE);
  await writeFile(join(dir, "README.md"), "notes");
  await writeFile(join(dir, "workers", "notes.txt"), "notes");
  assert.equal((await compile(dir)).plan.worker, "lead");
  assert.ok((await readdir(dir)).includes("README.md"));
});

await test("a path that cannot be read is refused by its cause", async (t) => {
  const dir = await factory(await scratch(t), BASE);
  await chmod(join(dir, "workers"), 0o000);
  try {
    await assert.rejects(compile(dir), (error) => {
      assert.match(String(error), /cannot be read \(EACCES\)/);
      return refusal("invalid")(error);
    });
  } finally {
    await chmod(join(dir, "workers"), 0o755);
  }
});

await test("keys that read as one name, such as true and 'true', are refused", async (t) => {
  const yaml = FACTORIES.checked.replace(
    "review: {prompt: Good?, outputs: go | redo}",
    "true: {prompt: First?, outputs: go | redo}\n        'true': {prompt: Second?, outputs: go | redo}",
  );
  assert.notEqual(yaml, FACTORIES.checked);
  await assert.rejects(compile(await factory(await scratch(t), yaml)), (error) => {
    assert.match(String(error), /the key true is given twice/);
    return refusal("invalid")(error);
  });
});

await test("a worker whose model is null runs on the factory's default", async (t) => {
  const maker = "---\nmodel: null\n---\nMake it well.\n";
  const dir = await factory(await scratch(t), BASE, { maker });
  assert.equal((await compile(dir)).workers.maker?.model, "local");
});
