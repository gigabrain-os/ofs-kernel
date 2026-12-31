# OFS kernel

A small engine that runs a software factory: work that passes through stages, done by AI agents, tested by your code and
approved by people. You describe the factory in files. The kernel runs it one stage at a time, waits for people where you
said it should, and keeps a record of everything that happened. Stop it at any moment, and it goes on where it was.

It runs factories written in the [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) (OFS) 0.2.0.

- **Small.** About 2,000 lines of JavaScript, two dependencies, no server.
- **Durable.** Each step is in a SQLite file before the next one starts. After a crash, open it again and it continues.
- **Any agent.** You supply one function that calls your agent or model. The kernel contains none.
- **People decide.** A gate stops the task until a person answers it, for a minute or a month.

A software factory can look like this. Blue is an agent, green your own code, yellow a person:

```mermaid
flowchart LR
  request([Request]) --> plan[Plan]
  plan --> approve{{Approve the plan?}}
  approve -- revise --> plan
  approve -- go --> build[Build]
  build --> tests[/Run the tests/]
  tests -- passed --> review[Review]
  tests -- failed --> build
  review -- changes needed --> build
  review -- good --> ship{{Ship it?}}
  ship -- not yet --> build
  ship -- yes --> done([Done])

  classDef agent fill:#dbeafe,stroke:#2563eb,color:#111
  classDef code fill:#dcfce7,stroke:#16a34a,color:#111
  classDef person fill:#fef3c7,stroke:#d97706,color:#111
  class plan,build,review agent
  class tests code
  class approve,ship person
```

> **Status:** before 1.0. The API can still change, and the kernel is not on npm yet.

## Try it

You need Node 24.2 or later. No account and no model: the example uses a stand-in for the agent.

```sh
git clone https://github.com/gigabrain-os/ofs-kernel.git
cd ofs-kernel/executor
npm ci --omit=dev --no-offline
export OFS_HOME="$PWD/.home"
examples/launch.mjs start examples/snippet 'const double = (n) => n * 2'
```

The source parses, so the task goes on, stops and asks you:

```text
gate decision: Keep this source?
answer with one of: keep | revise
```

Answer with the task's ID, which is printed above the question:

```sh
examples/launch.mjs answer TASK keep
```

The task completes. [A full transcript](executor/docs/DEMO.md) also shows a mistake sent back and corrected, a revision
and a refused answer.

## How it works

A **factory** is a folder. `factory.yaml` holds the stages, and `workers/` holds the instructions of each worker:

```yaml
schemaVersion: "0.2.0"
name: notes
repositories: []
workerDefaults: {model: haiku}
blueprint:
  worker: lead
  start: {to: write}
  stages:
    write:
      worker: author
      prompt: Write one sentence on the subject of the request.
      x-ofs: {after: short}
      to:
        - {stage: write, when: It is too long., x-ofs: {says: failed}}
        - {stage: name, when: It is short enough., x-ofs: {says: passed}}
    name:
      worker: lead
      prompt: Give the sentence a title. Return the title and the sentence.
      gates:
        approve: {prompt: Publish this?, outputs: publish}
      to: end
```

This is what it does:

```mermaid
flowchart LR
  request([Request]) --> write["write<br/>worker: author"]
  write --> short[/"after: short"/]
  short -- failed --> write
  short -- passed --> name["name<br/>worker: lead"]
  name --> approve{{"gate: approve<br/>Publish this?"}}
  approve -- publish --> done([Completed])

  classDef agent fill:#dbeafe,stroke:#2563eb,color:#111
  classDef code fill:#dcfce7,stroke:#16a34a,color:#111
  classDef person fill:#fef3c7,stroke:#d97706,color:#111
  class write,name agent
  class short code
  class approve person
```

| Word | Meaning |
|---|---|
| **Task** | One request on its way through the factory |
| **Stage** | One piece of work: a worker gets a prompt and returns text |
| **Step** (`before`, `after`) | Your code, run before or after the worker of a stage. It returns text, which goes on beside the worker's. A script that runs tests ends with 0 and prints `failed` or `passed` as its first line |
| **Gate** | A question to a person, with the answers that are allowed |
| **Edge** (`to`) | Where the task goes next. It can depend on a condition, which a worker judges, or on the first line of the result (`says`), which is compared |
| **Home** | The folder with the record of all tasks |

## Use it in your program

In the folder that holds your clone `ofs-kernel`, save the factory above as `notes/factory.yaml`. Then add its two workers:

```sh
mkdir -p notes/workers/lead notes/workers/author
printf -- '---\nworkerRole: foreman\n---\nJudge only by what you are given.\n' > notes/workers/lead/worker.md
printf -- '---\ndescription: Writes.\n---\nReturn only the sentence.\n' > notes/workers/author/worker.md
```

Save this as `run.mjs` beside them, and start it with `node run.mjs`. It calls Claude Code; any agent or API that returns text will do:

```js
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { open } from "./ofs-kernel/executor/src/host/index.mjs";

// Your agent: gets the stage, returns text.
async function turn({ kind, prompt, system, request, previous, added, model }, signal) {
  const ask = kind === "judge" ? `Answer yes or no: ${prompt}` : prompt;
  const last = `Previous result: ${previous ?? "none"}\n${added ?? ""}`;
  const text = [ask, `Request: ${request}`, last].join("\n\n");
  const args = ["-p", text, "--model", model, "--system-prompt", system];
  const call = promisify(execFile)("claude", args, { signal });
  call.child.stdin.end();
  const answer = (await call).stdout.trim();
  return kind === "judge" ? { yes: /^yes/i.test(answer) } : { text: answer };
}
turn.version = "1";

// Your step after the worker: gets its text, returns what it found.
const short = async ({ text }) => ({ text: text.length < 300 ? "passed" : "failed\nIt has 300 characters or more." });
short.version = "1";

const home = resolve("home");
mkdirSync(home, { recursive: true });
const human = {}; // Whoever holds this object can answer for a person.
const kernel = await open({ home, turn, after: { short }, human });

const dir = resolve("notes");
const { id } = await kernel.send({ kind: "start", key: randomUUID(), dir, request: "the sea" });

for await (const event of kernel.watch(id)) {
  console.log(event.type, event.data.text ?? "");
  if (event.type !== "gate.opened") continue;
  const { gate } = await kernel.read(id); // Here a real program would ask a person.
  await kernel.send({ kind: "answer", key: randomUUID(), id, gate: gate.id, text: "publish" }, human);
}
console.log(await kernel.read(id));
await kernel.close();
```

### Three operations

| Operation | What it does |
|---|---|
| `send(command, human?)` | `start`, `answer`, `pause`, `resume`, `cancel` or `annotate`. Returns once the command is recorded. The same `key` never takes effect twice |
| `read(id)` | The task now: its status, stage, open gate, output or error |
| `watch(id, after?)` | Every event of the task from the beginning, then live. `watch(null)` follows all tasks |

### Four functions you supply

| Function | When it is called |
|---|---|
| `turn` | A worker has work to do, or a condition to judge |
| `before` | A stage that names a step before its worker is entered |
| `after` | The worker of a stage that names a step after it has returned |
| `workspace` | Once per task, to prepare a folder, when the factory names repositories |

Each has a `version`. A task that began with one version is held, not continued, when you open the home with another.

## Good to know

- **After a crash** a call that had not finished is made again with the same `effect` ID. If your function changes something
  outside, use that ID to see whether it already did.
- **A failed task stays failed.** Start a new one with `from` to continue it with its earlier results.
- **One process writes a home at a time.** A second one is refused.
- **Your functions are not sandboxed.** They run with the rights of your program.
- **It does not** call models, create Git branches, retry failed work or show a user interface. That is left to what you
  build on it.

## Read more

- [Reference](executor/README.md): the command line, everything a factory may contain, limits and errors
- [API contract](packet/API.md): the exact rules for each operation, event and function
- [Design decisions](packet/DECISIONS.md): why it works the way it does
- [Contributing](CONTRIBUTING.md): how the kernel is built, tested and reviewed

## License

MIT, see [LICENSE](LICENSE). The Open Factory Spec and its schemas, in `packet/upstream`, are under MIT too, copyright Warp.
