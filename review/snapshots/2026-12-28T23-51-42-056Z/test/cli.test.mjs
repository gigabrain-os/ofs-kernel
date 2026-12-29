import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { FACTORIES, factory, scratch } from "./support.mjs";

const LAUNCHER = join(import.meta.dirname, "launcher.mjs");
const BARE = join(import.meta.dirname, "../src/cli/main.mjs");

/** @param {string} home @param {string} script @param {string[]} args @returns {Promise<{ code: number, out: string, err: string }>} */
function ofs(home, script, args) {
  const env = { ...process.env, OFS_HOME: home };
  return new Promise((resolve) => {
    execFile(process.execPath, ["--no-warnings", script, ...args], { env }, (error, out, err) => {
      resolve({ code: error === null ? 0 : Number(error.code), out, err });
    });
  });
}

/** @param {string} text @returns {PrintedLine[]} */
const jsonLines = (text) =>
  text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

await test("a person starts a task, stops at the gate, restarts, answers and sees the result", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.checked);

  const started = await ofs(home, LAUNCHER, [
    "start",
    dir,
    "make",
    "a",
    "thing",
    "--by",
    "user:ana",
  ]);
  assert.equal(started.code, 0, started.err);
  assert.match(started.out, /1 started .*request="make a thing" by="user:ana"/);
  assert.match(
    started.out,
    /is waiting at show\nworkspace .*\ngate review: Good\?\nanswer with one of: go \| redo/,
  );
  const id = /task (\S+) is waiting/.exec(started.out)?.[1] ?? "";

  const read = jsonLines((await ofs(home, LAUNCHER, ["read", id, "--json"])).out)[0];
  assert.deepEqual([read?.status, read?.gate?.name, read?.stage], ["waiting", "review", "show"]);

  const wrong = await ofs(home, LAUNCHER, ["answer", id, "maybe", "--json"]);
  assert.equal(wrong.code, 1);
  const refusal = jsonLines(wrong.err)[0];
  assert.deepEqual(
    [refusal?.code, Object.keys(refusal ?? {}).toSorted()],
    ["answer", ["code", "message", "next"]],
  );

  const stale = await ofs(home, LAUNCHER, ["answer", id, "go", "--gate", `${id}.v9.g0`]);
  assert.match(stale.err, /^conflict: .*\nnext: /);

  const answered = await ofs(home, LAUNCHER, [
    "answer",
    id,
    "go",
    "--gate",
    read?.gate?.id ?? "",
    "--note",
    "fine",
    "--json",
  ]);
  assert.equal(answered.code, 0, answered.err);
  const lines = jsonLines(answered.out);
  assert.deepEqual(
    [lines[0]?.type, lines[0]?.data?.note, lines.at(-2)?.type],
    ["gate.answered", "fine", "completed"],
  );
  assert.deepEqual([lines.at(-1)?.status, lines.at(-1)?.output], ["completed", "show 2"]);

  const record = await ofs(home, LAUNCHER, ["watch", id, "--after", "12"]);
  assert.match(record.out, /^ {2}13 returned .*\n {2}14 gate\.opened/);
  const feed = jsonLines((await ofs(home, LAUNCHER, ["feed", "--json"])).out);
  assert.deepEqual(
    [feed.length, feed[0]?.type, feed.at(-1)?.type],
    [lines.at(-1)?.seq, "started", "completed"],
  );
});

await test("the bare client inspects, answers and cancels; it starts nothing and runs nothing", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const refused = await ofs(home, BARE, ["start", dir, "anything"]);
  assert.deepEqual([refused.code, refused.err.split(":")[0]], [1, "unbound"]);

  const started = await ofs(home, LAUNCHER, ["start", dir, "write", "--json"]);
  const id = jsonLines(started.out).at(-1)?.id ?? "";
  const seen = await ofs(home, BARE, ["read", id]);
  assert.match(
    seen.out,
    /is waiting at draft\n.*\n.*\n.*\nheld, unbound: turn is pinned at version 1/,
  );

  const answered = await ofs(home, BARE, ["answer", id, "redo", "--json"]);
  const held = jsonLines(answered.out).at(-1);
  assert.deepEqual(
    [held?.status, held?.error?.code],
    ["running", "unbound"],
    "recorded, and left for the launcher",
  );
  const resumed = await ofs(home, LAUNCHER, ["watch", id, "--json"]);
  assert.deepEqual(
    [jsonLines(resumed.out).at(-1)?.status, jsonLines(resumed.out).at(-1)?.stage],
    ["waiting", "draft"],
  );

  const cancelled = await ofs(home, BARE, ["cancel", id, "--by", "user:ben"]);
  assert.match(cancelled.out, /is cancelled at draft/);
  const usage = await ofs(home, BARE, ["explode"]);
  assert.deepEqual(
    [usage.code, usage.err.startsWith("invalid: no command explode\nnext: usage: ofs")],
    [1, true],
  );
});

await test("an argument the client cannot parse is reported with an API 1 code", async (t) => {
  const home = join(await scratch(t), "home");
  const run = await ofs(home, BARE, ["--json", "--bogus"]);
  const refused = jsonLines(run.err)[0];
  assert.deepEqual([run.code, refused?.code, typeof refused?.next], [1, "invalid", "string"]);
  assert.match(refused?.message ?? "", /--bogus/);
});

await test("repeating an answer with the same --key returns the task", async (t) => {
  const root = await scratch(t);
  const home = join(root, "home");
  const dir = await factory(root, FACTORIES.gated);
  const started = await ofs(home, LAUNCHER, ["start", dir, "write"]);
  const id = /task (\S+) is waiting/.exec(started.out)?.[1] ?? "";
  const first = await ofs(home, LAUNCHER, ["answer", id, "go", "--key", "k1"]);
  assert.match(first.out, /is completed/, first.err);
  const again = await ofs(home, LAUNCHER, ["answer", id, "go", "--key", "k1"]);
  assert.deepEqual([again.code, again.err], [0, ""]);
  assert.match(again.out, /is completed/);
  const other = await ofs(home, LAUNCHER, ["answer", id, "redo", "--key", "k1"]);
  assert.match(other.err, /^conflict: key k1 already carries another command/);
});

await test("the example launcher exits cleanly after a command that adds no event", async (t) => {
  const home = join(await scratch(t), "home");
  const example = join(import.meta.dirname, "../examples");
  const launcher = join(example, "launch.mjs");
  const started = await ofs(home, launcher, ["start", join(example, "snippet"), "const a = 1"]);
  assert.equal(started.code, 0, started.err);
  const id = /task (\S+) is waiting/.exec(started.out)?.[1] ?? "";
  const read = await ofs(home, launcher, ["read", id]);
  assert.match(read.out, /is waiting at review/);
  assert.equal(read.code, 0, `read exited ${read.code}: ${read.err}`);
});
