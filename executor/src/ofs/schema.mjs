import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { refuse } from "./fault.mjs";

const SCHEMAS = join(import.meta.dirname, "../../schemas");

/** @type {Promise<Record<SchemaName, SchemaCheck>> | undefined} */
let loading;

// The validator of this profile's two file kinds, compiled once from the shipped upstream schemas.
/** @returns {Promise<SchemaValidator>} */
export async function validator() {
  loading ??= load();
  const checks = await loading;
  return (name, value, label) => {
    const check = checks[name];
    if (check(value)) return;
    // The deepest error is the one that names the place; a failed alternative reports its parent.
    const [error] = (check.errors ?? []).toSorted(
      (a, b) => b.instancePath.length - a.instancePath.length,
    );
    const detail = error?.params.additionalProperty ?? error?.propertyName ?? "";
    const path = [label, ...(error?.instancePath.split("/").slice(1) ?? [])].join(".");
    throw refuse("invalid", `${error?.message ?? "the schema rejects it"} ${detail}`.trim(), path);
  };
}

/** @returns {Promise<Record<SchemaName, SchemaCheck>>} */
async function load() {
  // The upstream schemas leave `type` implied beside `required` and `pattern`.
  const ajv = new Ajv2020({ strictTypes: false });
  addFormats.default(ajv);
  // The two schemas the others refer to, and that refer to each other.
  for (const name of ["common", "import"]) ajv.addSchema(await schema(name), `${name}.schema.json`);
  return {
    factory: ajv.compile(await schema("factory")),
    worker: ajv.compile(await schema("worker")),
  };
}

/** @param {string} name @returns {Promise<object>} */
async function schema(name) {
  return JSON.parse(await readFile(join(SCHEMAS, `${name}.schema.json`), "utf8"));
}
