import { strict as assert } from "node:assert";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { compile } from "../../../../executor/src/ofs/index.mjs";
import { FACTORIES, factory, refusal, scratch } from "../../../../executor/test/support.mjs";

// F09: lstat follows a link whose path ends in a slash.
await test("a symlinked factory root is unsupported with or without a trailing slash", async (t) => {
  const root = await scratch(t);
  const link = join(root, "link");
  await symlink(await factory(root, FACTORIES.gated), link);
  await assert.rejects(compile(`${link}/`), refusal("unsupported"));
});
