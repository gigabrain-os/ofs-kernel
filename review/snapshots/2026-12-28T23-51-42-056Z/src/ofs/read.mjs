import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMap, isScalar, parseDocument, visit } from "yaml";
import { refuse } from "./fault.mjs";

const OTHER_RESOURCES = [
  "stages",
  "skills",
  "automations",
  "runners",
  "webhooks",
  "scorers",
  "benchmarks",
];
const FENCE = "---";

/** @param {string} dir @returns {Promise<Mapping>} */
export async function readFactory(dir) {
  if ((await kindOf(dir, ".")) !== "directory") {
    throw refuse("invalid", "the factory is a directory that holds factory.yaml", ".");
  }
  if ((await kindOf(join(dir, "factory.yaml"), "factory.yaml")) !== "file") {
    throw refuse("invalid", "the file is required", "factory.yaml");
  }
  return mapping(await textOf(join(dir, "factory.yaml"), "factory.yaml"), "factory.yaml");
}

/** @param {string} dir @returns {Promise<Record<string, WorkerFile>>} */
export async function readWorkers(dir) {
  const present = await readdir(dir).catch(unreadable("."));
  const other = OTHER_RESOURCES.find((name) => present.includes(name));
  if (other !== undefined) {
    throw refuse("unsupported", "this OFS resource is outside the profile", other);
  }
  /** @type {Record<string, WorkerFile>} */
  const workers = {};
  if ((await kindOf(join(dir, "workers"), "workers")) !== "directory") return workers;
  const names = await readdir(join(dir, "workers")).catch(unreadable("workers"));
  for (const name of names.toSorted()) {
    const worker = await readWorker(join(dir, "workers", name), `workers/${name}`);
    if (worker !== null) workers[name] = worker;
  }
  return workers;
}

/** @param {string} path @param {string} label @returns {Promise<WorkerFile | null>} */
async function readWorker(path, label) {
  if ((await kindOf(path, label)) !== "directory") return null;
  if ((await kindOf(join(path, "skills"), `${label}/skills`)) !== "absent") {
    throw refuse("unsupported", "worker skills are outside the profile", `${label}/skills`);
  }
  const file = `${label}/worker.md`;
  if ((await kindOf(join(path, "worker.md"), file)) !== "file") return null;
  const lines = (await textOf(join(path, "worker.md"), file)).replace(/\r\n?/g, "\n").split("\n");
  const closing = lines.findIndex((line, index) => index > 0 && line.trimEnd() === FENCE);
  if (lines[0]?.trimEnd() !== FENCE || closing < 0) {
    throw refuse("invalid", "a worker file opens and closes its frontmatter with --- lines", file);
  }
  const frontmatter = mapping(lines.slice(1, closing).join("\n"), file);
  return { frontmatter, body: lines.slice(closing + 1).join("\n") };
}

/** @param {string} path @param {string} label @returns {Promise<TreeKind>} */
async function kindOf(path, label) {
  const stat = await lstat(path).catch((error) =>
    error.code === "ENOENT" ? null : unreadable(label)(error),
  );
  if (stat === null) return "absent";
  if (stat.isSymbolicLink()) {
    throw refuse("unsupported", "symbolic links are left unfollowed", label);
  }
  return stat.isDirectory() ? "directory" : "file";
}

/** @param {string} path @param {string} label @returns {Promise<string>} */
function textOf(path, label) {
  return readFile(path, "utf8").catch(unreadable(label));
}

// A file system error other than absence is reported as it is, under the path it happened at.
/** @param {string} label @returns {(error: NodeJS.ErrnoException) => never} */
function unreadable(label) {
  return (error) => {
    throw refuse("invalid", `the path cannot be read (${error.code})`, label);
  };
}

/** @param {string} text @param {string} label @returns {Mapping} */
function mapping(text, label) {
  const document = parseDocument(text, { uniqueKeys: true });
  const [error] = document.errors;
  if (error !== undefined) throw refuse("invalid", error.message, label);
  if (document.contents === null) return {};
  if (!isMap(document.contents)) throw refuse("invalid", "the YAML is one mapping", label);
  visit(document, {
    // Keys such as true and 'true' are two in YAML and one as text, where the later would win.
    Map(_, { items }) {
      const names = items.map(({ key }) => String(isScalar(key) ? key.value : key));
      if (new Set(names).size < names.length) {
        throw refuse(
          "invalid",
          `two keys of one mapping read as the same name (${names.join(", ")})`,
          label,
        );
      }
    },
  });
  try {
    return document.toJS();
  } catch (cause) {
    // Aliases resolve here: one without an anchor, or one that expands past the limit, throws.
    throw refuse("invalid", cause instanceof Error ? cause.message : String(cause), label);
  }
}
