import { lstat, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { refuse } from "./fault.mjs";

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

// Every worker under workers/. The other resources of a factory tree belong to other programs.
/** @param {string} dir @returns {Promise<Record<string, WorkerFile>>} */
export async function readWorkers(dir) {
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

// Whether a path names a regular file under the root. It is judged as written: it is relative,
// has no .. segment and passes through no link.
/** @param {string} dir @param {string} file @returns {Promise<boolean>} */
export async function isFile(dir, file) {
  const steps = file.split("/");
  let found = !isAbsolute(file) && !steps.includes("..");
  let path = dir;
  for (const [index, step] of steps.entries()) {
    path = join(path, step);
    const stat = found ? await lstat(path).catch(() => null) : null;
    found = (index < steps.length - 1 ? stat?.isDirectory() : stat?.isFile()) === true;
  }
  return found;
}

/** @param {string} dir @param {string} file @param {string} label @returns {Promise<string>} */
export async function readPrompt(dir, file, label) {
  const text = (await isFile(dir, file)) ? await textOf(join(dir, file), label) : "";
  if (text === "") {
    throw refuse("invalid", "a prompt file is a nonempty regular file inside the factory", label);
  }
  return text;
}

/** @param {string} path @param {string} label @returns {Promise<WorkerFile | null>} */
async function readWorker(path, label) {
  if ((await kindOf(path, label)) !== "directory") return null;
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
  // Duplicate keys are found below, on the keys as YAML resolves them.
  const document = parseDocument(text, { uniqueKeys: false });
  const [error] = document.errors;
  if (error !== undefined) throw refuse("invalid", error.message, label);
  if (document.contents === null) return {};
  if (!isMap(document.contents)) throw refuse("invalid", "the YAML is one mapping", label);
  visit(document, { Map: (_, map) => uniqueKeys(map, document, label) });
  try {
    return document.toJS();
  } catch (cause) {
    // Aliases resolve here: one without an anchor, or one that expands past the limit, throws.
    throw refuse("invalid", cause instanceof Error ? cause.message : String(cause), label);
  }
}

// Every mapping of a document passes here before it becomes plain data. A key counts under the
// name it gets as an object property, after its alias is followed: true and 'true' are one name,
// and so are a key and an alias of it.
/** @param {import("yaml").YAMLMap} map @param {import("yaml").Document} document @param {string} label */
function uniqueKeys(map, document, label) {
  const names = new Set();
  for (const { key } of map.items) {
    const resolved = isAlias(key) ? key.resolve(document) : key;
    if (!isScalar(resolved)) throw refuse("invalid", "a mapping key is one scalar", label);
    const name = resolved.value === null ? "" : String(resolved.value);
    if (names.has(name)) throw refuse("invalid", `the key ${name} is given twice`, label);
    names.add(name);
  }
}
