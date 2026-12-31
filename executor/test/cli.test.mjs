import { strict as assert } from "node:assert";
import { execFile, execFileSync } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { run as client } from "../src/cli/main.mjs";
import { open } from "../src/host/index.mjs";
import { Runtime } from "../src/host/runtime.mjs";
import {
  EXTENSION,
  FACTORIES,
  factory,
  scratch,
  start,
  turns,
  until,
  waitFor,
  wiring,
} from "./support.mjs";

const LAUNCHER = join(import.meta.dirname, "launcher.mjs");
const BARE = join(import.meta.dirname, "../src/cli/main.mjs");
const ALMANAC = join(import.meta.dirname, "../../packet/fixtures/almanac");

/** @param {string} home @param {string} script @param {string[]} args @returns {Promise<{ code: number, out: string, err: string }>} */
function ofs(home, script, args) {
  const env = { ...process.env, OFS_HOME: home };
  return new Promise((resolve) => {
    execFile(process.execPath, ["--no-warnings", script, ...args], { env }, (error, out, err) => {
      resolve({ code: error === null ? 0 : Number(error.code), out, err });
    });
  });
}

// The client in this process, as a launcher runs it: the same words, with what it writes kept. A
// person at the terminal types `typed` when asked; the terminal stays open after it.
/** @param {import("node:test").TestContext} t @param {string | null} home @param {Wiring | Lent} wired */
function terminal(t, home, wired) {
  /** @param {string[]} args @param {string} [typed] */
  return async (args, typed) => {
    const said = { out: "", err: "" };
    const mocks = /** @type {const} */ (["stdout", "stderr"]).map((name) => {
      const stream = process[name];
      const write = stream.write.bind(stream);
      /** @param {string | Uint8Array} chunk */
      const keep = (chunk) => {
        // The client writes text; what the test runner writes meanwhile are bytes.
        if (typeof chunk !== "string") return write(chunk);
        said[name === "stdout" ? "out" : "err"] += chunk;
        return true;
      };
      return t.mock.method(stream, "write", keep);
    });
    const stdin = new PassThrough();
    if (typed !== undefined) stdin.write(typed);
    const terminalIn = t.mock.getter(process, "stdin", () => stdin);
    try {
      await client(wired, home === null ? args : ["--home", home, ...args]);
      return { ...said, code: process.exitCode ?? 0, stdin };
    } finally {
      process.exitCode = 0;
      for (const { mock } of [...mocks, terminalIn]) mock.restore();
    }
  };
}

/** @param {string} text @returns {string} The ID of the task a printed snapshot names. */
const idOf = (text) => /^task (\S+) is /m.exec(text)?.[1] ?? "";

/** @param {string} text @returns {PrintedLine[]} */
const jsonLines = (text) =>
  text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

await test("a launcher lends the kernel it has opened, uses it beside the command and closes it itself", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.checked);
  const human = {};
  const kernel = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => kernel.close());
  /** @type {string[]} */
  const seen = [];
  const watching = (async () => {
    for await (const { type } of kernel.watch(null)) seen.push(type);
  })();
  const say = terminal(t, null, { kernel, human });

  const started = await say(["start", dir, "a thing"]);
  assert.equal(started.code, 0, started.err);
  const id = idOf(started.out);
  assert.equal((await kernel.read(id)).status, "waiting", "it is still open");
  const refused = await terminal(t, join(root, "other"), { kernel, human })(["read", id]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /^invalid: the launcher has chosen the home/);
  assert.equal((await say(["read", "nobody"])).code, 1);
  const answered = await say(["answer", id, "go"]);
  assert.match(answered.out, /is completed/, answered.err);
  assert.equal((await kernel.read(id)).status, "completed", "an error left it open too");
  await kernel.close();
  await watching;
  assert.deepEqual([seen[0], seen.at(-1)], ["started", "completed"]);
});

// What a command that runs beside others writes, kept as one text, or a terminal that `breaks`.
/** @param {import("node:test").TestContext} t @param {(text: string) => boolean} [breaks] */
function written(t, breaks = () => false) {
  const said = { text: "" };
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    t.mock.method(stream, "write", (/** @type {string | Uint8Array} */ chunk) => {
      if (typeof chunk !== "string") return write(chunk);
      if (breaks(chunk)) throw new Error("the terminal is gone");
      said.text += chunk;
      return true;
    });
  }
  t.after(() => {
    process.exitCode = 0;
  });
  return said;
}

await test("two starts at once on a lent kernel are two tasks, also in one moment", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.gated);
  const human = {};
  const kernel = await open({ ...wiring(), home: join(root, "home"), human });
  t.after(() => kernel.close());
  t.mock.method(Date, "now", () => 1);
  const said = written(t);
  await Promise.all([1, 2].map(() => client({ kernel, human }, ["start", dir, "make"])));
  const ids = [...said.text.matchAll(/^task (\S+) is waiting/gm)].map(([, id]) => id);
  assert.deepEqual([ids.length, new Set(ids).size], [2, 2], said.text);
});

for (const command of ["feed", "watch"]) {
  await test(`a ${command} that fails on a lent kernel leaves it open and no watcher behind`, async (t) => {
    const root = await scratch();
    const human = {};
    const kernel = await open({ ...wiring(), home: join(root, "home"), human });
    t.after(() => kernel.close());
    const { id } = await kernel.send(start(await factory(root, FACTORIES.gated)));
    await until(kernel, id);
    /** @type {Feed[]} */
    const feeds = [];
    /** @type {Api["watch"]} */
    const watch = (...given) => {
      const feed = kernel.watch(...given);
      feeds.push(feed);
      return feed;
    };
    const said = written(t, (text) => text.includes(" started "));
    const lent = { kernel: { ...kernel, watch }, human };
    await client(lent, command === "feed" ? ["feed", "--follow"] : ["watch", id]);
    assert.match(said.text, /^uncertain: the terminal is gone/);
    // A watcher that was left has the next event of the record to give.
    assert.deepEqual([feeds.length, (await feeds[0]?.next())?.done], [1, true]);
    assert.equal((await kernel.read(id)).status, "waiting");
  });
}

await test("a person continues an ended task at a stage, with the results it had", async (t) => {
  const root = await scratch();
  const dir = await factory(root, FACTORIES.checked);
  const wired = wiring();
  const say = terminal(t, join(root, "home"), wired);
  const first = idOf((await say(["start", dir, "a thing"])).out);
  const early = await say(["start", dir, "again", "--from", first]);
  assert.match(early.err, /^conflict: /, "it has not ended");
  await say(["cancel", first]);

  const made = wired.calls.length;
  const again = await say(["start", dir, "again", "--from", first, "--stage", "show"]);
  assert.match(again.out, /is waiting at show/, again.err);
  const later = wired.calls.slice(made).filter(({ stage }) => stage !== undefined);
  assert.deepEqual(
    [...new Set(later.map(({ stage }) => stage))],
    ["show"],
    "no stage before it ran",
  );
  const { results } = /** @type {{ results: JsonObject }} */ (later[0]);
  assert.ok(Object.keys(results).length > 0, "the first task's results came along");
  const nowhere = await say(["start", dir, "again", "--stage", "nowhere"]);
  assert.equal(nowhere.code, 1);
  assert.match((await say(["start", dir, "again", "--from", "nobody"])).err, /^missing: /);
});

await test("a person starts a task, stops at the gate, restarts, answers and sees the result", async () => {
  const root = await scratch();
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

await test("the bare client inspects, answers and cancels; it starts nothing and runs nothing", async () => {
  const root = await scratch();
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

await test("an argument the client cannot parse is reported with an API 1 code", async () => {
  const home = join(await scratch(), "home");
  const run = await ofs(home, BARE, ["--json", "--bogus"]);
  const refused = jsonLines(run.err)[0];
  assert.deepEqual([run.code, refused?.code, typeof refused?.next], [1, "invalid", "string"]);
  assert.match(refused?.message ?? "", /--bogus/);
});

await test("repeating an answer with the same --key returns the task", async () => {
  const root = await scratch();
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

await test("the example launcher exits cleanly after a command that adds no event", async () => {
  const home = join(await scratch(), "home");
  const example = join(import.meta.dirname, "../examples");
  const launcher = join(example, "launch.mjs");
  const started = await ofs(home, launcher, ["start", join(example, "snippet"), "const a = 1"]);
  assert.equal(started.code, 0, started.err);
  const id = /task (\S+) is waiting/.exec(started.out)?.[1] ?? "";
  const read = await ofs(home, launcher, ["read", id]);
  assert.match(read.out, /is waiting at review/);
  assert.equal(read.code, 0, `read exited ${read.code}: ${read.err}`);
});

await test("an answer repeated with its --key after the task moved on returns the task", async () => {
  const root = await scratch();
  const home = join(root, "home");
  const started = await ofs(home, LAUNCHER, [
    "start",
    await factory(root, FACTORIES.gated),
    "write",
  ]);
  const id = /task (\S+) is waiting/.exec(started.out)?.[1] ?? "";
  const redo = ["answer", id, "redo", "--key", "k1", "--json"];
  const first = jsonLines((await ofs(home, LAUNCHER, redo)).out).at(-1);
  assert.deepEqual(
    [first?.status, first?.gate?.id],
    ["waiting", `${id}.v2.g0`],
    "the next gate is open",
  );
  const again = await ofs(home, LAUNCHER, redo);
  assert.deepEqual([again.code, again.err], [0, ""]);
  assert.deepEqual(jsonLines(again.out).at(-1), first, "nothing was answered twice");
  const other = await ofs(home, LAUNCHER, ["answer", id, "go", "--key", "k1"]);
  assert.match(other.err, /^conflict: key k1 already carries another command/);
});

await test("control characters in factory text print as visible codes", async () => {
  const root = await scratch();
  const yaml = FACTORIES.gated.replace("prompt: Good?", String.raw`prompt: "Good?\e[2K\u009b1A"`);
  const started = await ofs(join(root, "home"), LAUNCHER, [
    "start",
    await factory(root, yaml),
    "write",
  ]);
  assert.match(started.out, /gate review: Good\?\\x1b\[2K\\x9b1A\n/);
  assert.doesNotMatch(started.out.replaceAll("\n", ""), /\p{Cc}/u);
});

await test("a home that cannot be created is refused with its cause and what to do", async () => {
  const root = await scratch();
  const file = join(await factory(root, FACTORIES.gated), "factory.yaml");
  const refused = await ofs(join(file, "home"), BARE, ["feed"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /^invalid: home .+ cannot be taken \(.*ENOTDIR/);
  assert.match(refused.err, /\nnext: Give the host a home directory it can create and write\.\n$/);
});

await test("the example launcher keeps everything in the home --home names", async () => {
  const root = await scratch();
  const example = join(import.meta.dirname, "../examples");
  const args = ["--home", join(root, "named"), "start", join(example, "snippet"), "const a = 1"];
  const started = await ofs(join(root, "environment"), join(example, "launch.mjs"), args);
  assert.equal(started.code, 0, started.err);
  assert.deepEqual((await readdir(root)).toSorted(), ["named"]);
  const kept = (await readdir(join(root, "named"))).toSorted();
  assert.deepEqual(kept, ["adapter", "journal.db", "sweep.pos", "work"]);
});

await test("the example launcher takes a relative --home, command after command", async () => {
  const cwd = await scratch();
  const example = join(import.meta.dirname, "../examples");
  const { OFS_HOME: _unset, ...env } = process.env;
  /** @param {string[]} args */
  const launch = (...args) => {
    const all = ["--no-warnings", join(example, "launch.mjs"), "--home", "named", ...args];
    return execFileSync(process.execPath, all, { cwd, env, encoding: "utf8" });
  };
  const out = launch("start", join(example, "snippet"), "const a = 1");
  assert.match(out, /is waiting at review/);
  assert.ok(out.includes(`workspace ${join(await realpath(cwd), "named", "work")}`), out);
  const id = /task (\S+) is waiting/.exec(out)?.[1] ?? "";
  assert.match(launch("answer", id, "keep"), /is completed at review/);
});

await test("tabs and line breaks in output print as they are; a lone carriage return prints as a code", async () => {
  const root = await scratch();
  const example = join(import.meta.dirname, "../examples");
  const source = "function f() {\r\n\treturn 1;\r\n}\rhidden";
  const args = ["start", join(example, "snippet"), source];
  const started = await ofs(join(root, "home"), join(example, "launch.mjs"), args);
  const id = /task (\S+) is waiting/.exec(started.out)?.[1] ?? "";
  const kept = await ofs(join(root, "home"), join(example, "launch.mjs"), ["answer", id, "keep"]);
  assert.match(kept.out, /\noutput: function f\(\) \{\n\treturn 1;\n\}\\x0dhidden\n/);
});

await test("the client runs a factory with nested scopes from start to completed", async () => {
  const home = join(await scratch(), "home");

  const started = await ofs(home, LAUNCHER, ["start", ALMANAC, "read", "the", "gauge"]);
  assert.equal(started.code, 0, started.err);
  assert.match(
    started.out,
    /^ {3}4 entered {7}stage="measure" scope="gather" visit=1 worker="collector"$/m,
  );
  assert.match(
    started.out,
    /^ {2}14 requested {5}stage="start" scope="settle" visit=3 kind="judge" worker="arbiter"$/m,
  );
  assert.match(
    started.out,
    /^ {2}22 entered {7}stage="stamp" scope="seal" visit=5 worker="clerk"$/m,
  );
  assert.match(started.out, /^ {2}26 exited {8}stage="seal" scope="settle" visit=6$/m);
  assert.match(
    started.out,
    /^ {2}29 gate\.opened {3}stage="settle" visit=7 name="keeper" prompt="Keep this figure\?" outputs="keep \| redo"$/m,
  );
  const id = /task (\S+) is waiting at settle/.exec(started.out)?.[1] ?? "";
  assert.ok(id, started.out);
  assert.match(
    started.out,
    new RegExp(
      `is waiting at settle\ngate keeper: Keep this figure\\?\nanswer with one of: keep \\| redo\n  ofs answer ${id} WORD --gate ${id}\\.v7\\.g0`,
    ),
  );

  const seen = jsonLines((await ofs(home, LAUNCHER, ["watch", id, "--json"])).out);
  const measure = seen.find((line) => line.type === "entered" && line.data?.stage === "measure");
  const stamp = seen.find((line) => line.type === "entered" && line.data?.stage === "stamp");
  const sealExit = seen.find((line) => line.type === "exited" && line.data?.stage === "seal");
  const gate = seen.find((line) => line.type === "gate.opened");
  assert.equal(measure?.data?.scope, "gather");
  assert.equal(stamp?.data?.scope, "seal");
  assert.equal(sealExit?.data?.scope, "settle");
  assert.deepEqual(
    [gate?.data?.stage, gate?.data?.visit, gate?.data?.name, gate?.data?.scope],
    ["settle", 7, "keeper", undefined],
  );

  const answered = await ofs(home, LAUNCHER, ["answer", id, "keep", "--gate", `${id}.v7.g0`]);
  assert.equal(answered.code, 0, answered.err);
  assert.match(answered.out, /entered {7}stage="proof" scope="issue" visit=9 worker="clerk"$/m);
  assert.match(answered.out, /exited {8}stage="issue" visit=10$/m);
  assert.match(answered.out, /^ {2}47 completed {5}output="proof 9"$/m);
  assert.match(answered.out, /is completed at issue\noutput: proof 9\n$/);
});

await test("an answer without its word is asked for at the terminal, under the gate it is for", async (t) => {
  const root = await scratch();
  const ofsHere = terminal(t, join(root, "home"), wiring());
  const id = idOf((await ofsHere(["start", await factory(root, FACTORIES.gated), "write"])).out);
  const asked = await ofsHere(["answer", id], "  go  \n");
  assert.equal(asked.code, 0, asked.err);
  assert.match(asked.err, /Good\?.*go \| redo/, "the question names the gate and its words");
  assert.match(asked.out, /^task \S+ is waiting at draft\ngate review: Good\?\n/);
  assert.match(asked.out, /gate\.answered .*text="go"/);
  assert.match(asked.out, /is completed at draft\noutput: draft 1\n$/);
  assert.ok(asked.stdin.isPaused(), "the terminal is given back, so the client can end");
});

await test("an answer that no gate waits for is a conflict at once, and nothing is asked", async (t) => {
  const root = await scratch();
  const ofsHere = terminal(t, join(root, "home"), wiring());
  const dir = await factory(root, FACTORIES.gated);
  const done = idOf((await ofsHere(["start", dir, "one"])).out);
  await ofsHere(["answer", done, "go"]);
  const stopped = idOf((await ofsHere(["start", dir, "two"])).out);
  await ofsHere(["cancel", stopped]);
  for (const args of [[done], [done, "go"], [stopped, "--key", "k"]]) {
    const refused = await ofsHere(["answer", ...args], "go\n");
    assert.deepEqual([refused.code, refused.out], [1, ""], args.join(" "));
    assert.match(refused.err, /^conflict: .*\nnext: /);
  }
});

await test("a key repeats the answer it carried only where --gate names no other gate", async (t) => {
  const root = await scratch();
  const ofsHere = terminal(t, join(root, "home"), wiring());
  const id = idOf((await ofsHere(["start", await factory(root, FACTORIES.gated), "write"])).out);
  await ofsHere(["answer", id, "redo", "--key", "k1"]);
  // The second gate is open now: k1 belongs to the first one.
  const other = await ofsHere(["answer", id, "redo", "--key", "k1", "--gate", `${id}.v2.g0`]);
  assert.match(other.err, /^conflict: key k1 already carries another command/);
  // A wrong word at the open gate is reported as such, not as a conflict with the gate before.
  assert.match((await ofsHere(["answer", id, "maybe", "--key", "k2"])).err, /^answer: /);
  assert.match((await ofsHere(["read", id])).out, /is waiting at draft/);
});

await test("a command without what it needs is invalid, and an unexpected error is uncertain", async (t) => {
  const root = await scratch();
  const home = join(root, "home");
  const ofsHere = terminal(t, home, wiring());
  const dir = await factory(root, FACTORIES.gated);
  for (const args of [[], ["start"], ["start", dir], ["read"], ["watch"], ["answer"]]) {
    const refused = await ofsHere(args);
    assert.deepEqual([refused.code, refused.out], [1, ""], args.join(" "));
    assert.match(refused.err, /^invalid: /);
  }
  for (const name of ["cancel", "pause", "resume"]) {
    assert.match((await ofsHere([name])).err, /^invalid: name a task\n/);
  }
  for (const name of ["cancel", "pause"]) {
    // The command is judged first, whatever the task.
    assert.match((await ofsHere([name, "absent", "--by", ""])).err, /^invalid: .*\(by\)\n/);
  }
  assert.match((await ofsHere(["start", dir, "write", "--by", ""])).err, /^invalid: .*\(by\)\n/);
  const broken = Object.defineProperty(wiring(), "turn", {
    enumerable: true,
    get: () => {
      throw new Error("no such tool");
    },
  });
  const failed = await terminal(t, home, broken)(["feed"]);
  assert.equal(failed.code, 1);
  assert.match(failed.err, /^uncertain: no such tool\nnext: /);
});

await test("the record shows progress, the reason of a failure and no field without a value", async (t) => {
  const root = await scratch();
  const wired = wiring((x) => {
    x.report({ note: "half" });
    throw new Error("the tool is gone");
  });
  const ofsHere = terminal(t, join(root, "home"), wired);
  const failed = await ofsHere(["start", await factory(root, FACTORIES.gated), "write"]);
  const id = idOf(failed.out);
  assert.match(failed.out, /^ +~ progress .*"note":"half"/m);
  assert.match(failed.out, /^ +\d+ failed .*worker: the tool is gone$/m);
  assert.match(failed.out, /\ntask \S+ is failed at draft\nworker: the tool is gone\nnext: /);
  assert.doesNotMatch(failed.out, /null|undefined/);

  const workspace = Object.assign(async () => ({}), { version: "1" });
  const early = terminal(t, join(root, "home"), { ...wired, workspace });
  const started = await early(["start", await factory(root, FACTORIES.checked), "make"]);
  assert.match(started.out, /^task \S+ is failed\nworker: /m, "it failed before any stage");
  // On the feed of the home a line gives the pos of its event and the task it belongs to.
  const feed = await early(["feed"]);
  const before = failed.out.split("\n").filter((line) => /^ +\d/.test(line)).length;
  assert.equal(feed.code, 0, feed.err);
  assert.match(feed.out, new RegExp(`^ +1 ${id} started `));
  assert.match(feed.out, new RegExp(`^ +${before + 1} ${idOf(started.out)} started `, "m"));
});

await test("the record shows the line an edge was taken with, and the snapshot what was added", async (t) => {
  const root = await scratch();
  const says = `[{stage: end, when: It is sound., ${EXTENSION}: {says: sound 1}}]`;
  const yaml = FACTORIES.checked.replace("to: show", `to: ${says}`);
  assert.notEqual(yaml, FACTORIES.checked);
  const done = await terminal(
    t,
    join(root, "home"),
    wiring(),
  )(["start", await factory(root, yaml), "make"]);
  assert.match(done.out, /^ +\d+ routed +visit=1 to="end" says="sound 1"$/m, done.err);
  assert.match(done.out, /^ +\d+ completed +output="make 1" added="sound 1"$/m);
  assert.match(done.out, /\noutput: make 1\nadded: sound 1\n/);
});

await test("without --home and OFS_HOME the home is .ofs in the home directory of the user", async (t) => {
  const user = await scratch();
  const name = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const { [name]: before, OFS_HOME } = process.env;
  t.after(() => {
    Object.assign(process.env, { [name]: before, OFS_HOME });
    if (OFS_HOME === undefined) delete process.env.OFS_HOME;
  });
  process.env[name] = user;
  delete process.env.OFS_HOME;
  await client(wiring(), ["feed"]);
  assert.deepEqual(await readdir(user), [".ofs"]);
});

await test("pause prints the paused task and how to resume it; resume follows it on", async (t) => {
  const root = await scratch();
  const ofsHere = terminal(t, join(root, "home"), wiring());
  const id = idOf((await ofsHere(["start", await factory(root, FACTORIES.gated), "write"])).out);
  const pause = ["pause", id, "--key", "k1", "--by", "user:ana"];
  const paused = await ofsHere(pause);
  assert.equal(paused.code, 0, paused.err);
  const shown = `^task ${id} is waiting at draft\ngate review: .*\n.*\n.*\npaused.*\n  ofs resume ${id}\n$`;
  assert.match(paused.out, new RegExp(shown), "the snapshot, and no record");
  assert.equal((await ofsHere(pause)).out, paused.out, "the same key again");
  assert.match((await ofsHere(["pause", id])).err, /^conflict: the task is already paused\n/);
  assert.equal(jsonLines((await ofsHere(["read", id, "--json"])).out)[0]?.paused, true);

  // An answer is taken, and the client does not wait for what follows it.
  const answered = await ofsHere(["answer", id, "redo"]);
  assert.equal(answered.code, 0, answered.err);
  assert.match(answered.out, /gate\.answered .*\ntask \S+ is running at draft\npaused/);
  assert.match((await ofsHere(["watch", id])).out, /paused {8}by="user:ana"\n/);

  const resume = ["resume", id, "--key", "k2", "--by", "user:ben"];
  const resumed = await ofsHere(resume);
  assert.equal(resumed.code, 0, resumed.err);
  assert.match(resumed.out, /^ +\d+ resumed {7}by="user:ben"\n +\d+ requested /);
  assert.match(resumed.out, /gate\.opened .*\ntask \S+ is waiting at draft\n/);
  assert.doesNotMatch(resumed.out, /^paused/m);
  assert.match(
    (await ofsHere(resume)).out,
    /^task \S+ is waiting at draft\n/,
    "the same key again",
  );
  assert.match((await ofsHere(["resume", id])).err, /^conflict: the task is not paused\n/);
});

await test("a client that follows a task stops when another client of its host pauses it", async (t) => {
  const root = await scratch();
  let visits = 0;
  const wired = wiring(({ kind, signal }) => {
    if (kind !== "work" || ++visits === 1) return undefined;
    return new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("stop"))));
  });
  const ofsHere = terminal(t, join(root, "home"), wired);
  const id = idOf((await ofsHere(["start", await factory(root, FACTORIES.gated), "write"])).out);
  // The client opens its host itself; the answer shows this test that host and its human object.
  /** @type {{ host: Runtime, human: unknown }[]} */
  const seen = [];
  const { send } = Runtime.prototype;
  t.mock.method(
    Runtime.prototype,
    "send",
    /** @this {Runtime} @param {unknown} command @param {unknown} human */
    function (command, human) {
      seen.push({ host: this, human });
      return send.call(this, command, human);
    },
  );
  const following = ofsHere(["answer", id, "redo"]);
  await waitFor(() => visits === 2);
  const [other] = seen;
  assert.ok(other);
  await other.host.send({ kind: "pause", key: "p", id, by: "user:ben" }, other.human);
  const { code, out, err } = await following;
  assert.equal(code, 0, err);
  assert.match(out, new RegExp(`paused {8}by="user:ben"\ntask ${id} is running at draft\npaused`));
  assert.ok(out.endsWith(`\n  ofs resume ${id}\n`));
});

const WAITING = `schemaVersion: "0.2.0"
name: sample
workerDefaults: {model: local}
repositories: []
blueprint:
  worker: lead
  start: {to: merge}
  stages:
    merge:
      worker: lead
      prompt: Wait for it.
      ${EXTENSION}: {wait: merged, who: reviewer}
      to:
        - {stage: end, when: It is in., ${EXTENSION}: {says: "merged"}}
        - {stage: end, when: It was closed.}
`;

await test("a client follows a stage that waits, and another sees for what and answers it", async (t) => {
  const root = await scratch();
  const human = {};
  let calls = 0;
  /** @param {JsonObject} _input @param {AbortSignal} signal @param {Report} report */
  const merged = (_input, signal, report) => {
    calls++;
    return new Promise((_, no) => {
      signal.addEventListener("abort", () => no(new Error("stop")));
      report({ waiting: { for: "checks", says: "Two\u001b run." } });
    });
  };
  const wait = { merged: Object.assign(merged, { version: "1" }) };
  const kernel = await open({ ...wiring(), wait, home: join(root, "home"), human });
  t.after(() => kernel.close());
  const ofsHere = terminal(t, null, { kernel, human });
  let ended = false;
  const dir = await factory(root, WAITING);
  const { id } = await kernel.send(start(dir));
  await waitFor(() => calls === 1);
  const following = ofsHere(["watch", id]).finally(() => {
    ended = true;
  });
  await turns(20);
  assert.equal(ended, false, "it goes on while the call waits");
  const gate = (await kernel.read(id)).waits?.gate;
  const command = { kind: "answer", id, key: "k", gate, text: "merged", note: "at 7" };
  await kernel.send(command, human);
  const { out } = await following;
  assert.equal((await kernel.read(id)).output, "merged\nat 7");
  const again = await ofsHere(["answer", id, "merged", "--note", "at 7", "--key", "k"]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /is completed at merge\noutput: merged\nat 7\n$/);
  const other = await ofsHere(["answer", id, "merged", "--note", "at 7"]);
  assert.match(other.err, /^conflict: .* waits for no answer\nnext: /);
  assert.match(out, /entered {7}stage="merge" visit=1 wait="merged"$/m);
  assert.match(
    out,
    /wait\.began {4}stage="merge" visit=1 kind="wait" for="checks" who="reviewer" says="Two\\u001b run\."$/m,
  );
  assert.match(out, /wait\.answered .*text="merged" note="at 7"$/m);
  assert.equal(calls, 1);

  const second = (await kernel.send(start(dir, "second"))).id;
  await waitFor(() => calls === 2);
  const read = await ofsHere(["read", second]);
  const waits = (await kernel.read(second)).waits;
  const lines = [
    `task ${second} is waiting at merge`,
    `waits for checks on reviewer since ${waits?.since}`,
    "Two\\x1b run.",
    "answer in its place, which nothing has confirmed, with one of these; --note TEXT adds lines below it, such as an address:",
    "  merged: goes to end, It is in.",
    "  end: goes to end, It was closed.",
    `  ofs answer ${second} TEXT --gate ${waits?.gate}`,
  ];
  assert.equal(read.out, `${lines.join("\n")}\n`);
  // Without a word it is asked for, under what the task waits for.
  const asked = await ofsHere(["answer", second], " end \n");
  assert.equal(asked.code, 0, asked.err);
  assert.ok(asked.out.startsWith(read.out), asked.out);
  assert.match(asked.out, /is completed at merge/);
});

await test("a client stops at a question, shows it with its choices, and the answer goes on", async (t) => {
  const root = await scratch();
  const question = {
    choices: ["Keep it", { b: 1 }],
    comment: "It breaks\u001b a rule.",
    question: "Keep the old one?",
  };
  const wired = wiring(({ kind, ...x }) => {
    const { asked = [] } = /** @type {{ asked?: JsonObject[] }} */ (/** @type {unknown} */ (x));
    if (kind !== "work" || asked.length > 1) return undefined;
    return { question: asked.length === 0 ? question : { question: "Sure?" } };
  });
  const ofsHere = terminal(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.gated);
  const { out, code } = await ofsHere(["start", dir, "write"]);
  const id = idOf(out);
  const record = (await ofsHere(["watch", id, "--json"])).out.trim().split("\n");
  const began = record.map((line) => JSON.parse(line)).find(({ type }) => type === "wait.began");
  const { at: since, gate } = began.data;
  const lines = [
    `task ${id} is waiting at draft`,
    `waits for question on person since ${since}`,
    "Keep the old one?",
    "It breaks\\x1b a rule.",
    "  - Keep it (recommended)",
    '  - {"b":1}',
    "answer in your own words or with a choice:",
    `  ofs answer ${id} TEXT --gate ${gate}`,
  ];
  assert.equal(code, 0);
  assert.ok(out.endsWith(`\n${lines.join("\n")}\n`), out);
  const next = await ofsHere(["answer", id, "In my own words", "--key", "k"]);
  assert.match(next.out, /wait\.answered .*text="In my own words"$/m);
  assert.match(
    next.out,
    /\nSure\?\nanswer in your own words or with a choice:\n {2}ofs answer \S+ TEXT --gate \S+\n$/,
  );
  const typed = await ofsHere(["answer", id], "Yes, do\n");
  assert.match(typed.err, /^Sure\? /);
  assert.match(typed.out, /wait\.answered .*text="Yes, do"$/m);
  assert.match(typed.out, /is waiting at draft\ngate review: Good\?\n/);
});

await test("a task started with --unattended may not ask", async (t) => {
  const root = await scratch();
  const wired = wiring(({ kind }) =>
    kind === "work" ? { question: { question: "May I?" } } : undefined,
  );
  const ofsHere = terminal(t, join(root, "home"), wired);
  const dir = await factory(root, FACTORIES.gated);
  const alone = await ofsHere(["start", dir, "write", "--unattended"]);
  assert.match(alone.out, /started .*unattended=true/);
  assert.match(alone.out, /is failed at draft/);
  assert.equal(wired.calls[0]?.unattended, true);
  assert.match((await ofsHere(["start", dir, "write"])).out, /waits for question on person/);
  assert.equal("unattended" in (wired.calls[1] ?? {}), false);
});
