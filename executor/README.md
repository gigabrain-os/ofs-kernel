# ofs-executor

A small local executor for [Open Factory Spec](schemas/SOURCE.md) 0.2.0 blueprints. It compiles
one factory directory into a plan, runs it stage by stage through functions the operator wires,
pauses at human gates, and keeps everything in one SQLite journal per home. It implements
API 1 and local blueprint profile 1 of the build packet. Requires Node 24.

| Directory | Role | Imports |
|---|---|---|
| `src/engine` | Pure reducer: plan + state + one input → state, records, at most one request | nothing |
| `src/ofs` | Reads a factory tree, validates it, returns plain plan data | `yaml`, `ajv` |
| `src/host` | Journal, calls with stall and wall clocks, feeds, `open()` | engine, ofs, `node:sqlite` |
| `src/cli` | Terminal client `ofs` | host |
| `schemas` | The twelve upstream schemas, unmodified, MIT (see `schemas/LICENSE`) | |

## Use from code

```js
import { open } from "ofs-executor";

const human = {}; // the capability: every command but start needs this exact object
const api = await open({ home, turn, before: { notes }, after: { parses }, wait: { merged }, workspace, limits: { stall: 600_000 }, human });
const { id } = await api.send({ kind: "start", key: "order-17", dir: "/factories/repair", request: "…" });
for await (const event of api.watch(id)) if (event.type === "gate.opened") break;
const { gate } = await api.read(id);
await api.send({ kind: "answer", key: "order-17-ok", id, gate: gate.id, text: "keep", note: "fine" }, human);
await api.close();
```

`turn`, each function in `before`, `after` and `wait` and `workspace` are async functions `(input, signal, report)` with a
`.version` string. A task pins the versions it started with. A host that binds another version
holds the task: its snapshot carries `error.code === "unbound"`, reading, answering and
cancelling still work, and it continues when a host opens with the pinned version. A function
called again with an effect ID it has seen returns its stored result or rejects with code
`uncertain`.

`before` and `after` hold steps a leaf may name with `x-ofs: {before: NAME, after: NAME}`. On each
visit of the leaf the one is called before the turn and the other when the turn has returned, before
any gate or edge, each with `effect`, `task`, `stage`, `visit`, `request`, `dir`, `results`,
`previous`, `added` and `answers`; `after` also gets the `text` of the turn. Each returns `{text}`.
That of `before` is `prepared` in the input of that turn. That of `after` is `added` beside the text
of the visit wherever it goes: the next calls, `results`, `completed` and the snapshot. It is left
out where there is none. Each is recorded as a call of its kind and, once recorded, never made again
for the visit. One that rejects or returns anything else fails the task, and what would have
followed is not asked for.

An entry of `to` may say `x-ofs: {says: LINE}` beside its `when`. It is taken when the first line of
`added`, or of the text of a stage without a step after its worker, is LINE, less the white space at
its end. Nobody is asked, and `routed` has the line as `says`. A script that runs tests ends with 0
and prints `failed` or `passed` as its first line; one that ends otherwise has broken.

A worker has one session for a task and those that continue it, `CHAIN/worker/NAME`: all its stages
and all it judges share that context window. A leaf with `x-ofs: {contextWindow: own}` has one of
its own, `CHAIN/LEAF`, kept over its visits. A task begun before workers shared a session, and every
task that continues it, keeps the names it had; `started` says which with `contextWindow`, `worker`
or `stage`.

A leaf with `x-ofs: {folder: own}` asks for a directory of its own: its turn and steps receive
`folder: "own"` beside the task's `dir` and decide where it works, and it has a session of its own.
A start of such a factory is refused unless `turn.folders` is `true`. With `workspace.bare` `true`
a task without repositories is given a directory too, with `repositories` `[]`; that is settled at
its start.

`start` takes five optional fields beside `by`. `stage` begins the task at that stage, past the root's
`start.to`: a leaf is entered on visit 1, a scope stage begins at its own start. `from` names an
ended task of the home: the new task has its own ID, pins the factory as it is now, begins from
the latest results of the named task (each with visit 0) and goes on in its sessions, and
`workspace` is told which task and directory it continues. `until` names a stage: the task
completes with that stage's text the first time the stage is done, which is when its work has
finished (for a scope stage, when the scope was left) and each gate of that visit was answered
or skipped; the edges of the stage are left unjudged. `workspace` is a JSON object of at most
65536 bytes that says what this task needs of its directory: `started` records it and the
`workspace` function receives it, no other function does, and a factory without repositories
refuses it. `unattended`, with `true` as its one value, says that nobody is there (Questions, below).
`annotate` (`key id type data? by?`) records a remark as one `annotated` event and changes
nothing else; a consumer reads it from `watch`. The terminal client sends neither yet.

`pause` (`key id by?`) holds one task until `resume` (`key id by?`), also over a restart, while
the other tasks go on. Each is recorded as one event, `paused` or `resumed`, with `by`. The
snapshot carries `paused: true` meanwhile; status, stage and an open gate stay as they are. The
signal of a running call is aborted, and what the call still returns or reports is dropped; a
function that ignores its signal may go on working outside. On resume the call is made again
with the same effect ID and input and with new clocks, but not before the aborted one has
settled. An open gate can be answered while the task is paused: the answer is recorded, and what
follows from it waits for resume. A pause of a paused task, a resume of one that is not, and
either on an ended task fail with `conflict`.

## Waiting

The status `waiting` says that the task waits for something, and `waits` in the snapshot for what:
`{for, who, says, since}`. It stands there at an open gate (`for` is the gate, `who` is `person`), at a
question, and while the call that runs says that it waits. A client that wants an open gate looks
for `gate`, and one that can answer all three for `gate` or `waits.gate`.

Any function says so with `report({waiting: {for, who?, says?}})` and that it goes on with
`report({waiting: null, by?})`. Both clocks rest meanwhile and begin anew after it. `wait.began` is
recorded when `for` or `who` is another than before, and `wait.ended` when it goes on; other words in
`says` are progress. A settled call ends its wait without an event. A call made again after a restart
or a pause keeps its wait only if its first report says the same; until then the stall clock runs.
A wrong `waiting` throws `invalid` inside the function and counts for nothing.

A leaf with `x-ofs: {wait: NAME, who: WHO}` does nothing else: `wait[NAME]` is called in place of the
turn, with `since`, and the text it returns is the text of the visit. `entered` and `requested` name
it as `wait`. Its worker is not called and its prompt tells people what is waited for. Once it has
reported that it waits a person may answer in its place, under `waits.gate`, with one of the words
in `waits.ways`: the line an edge names with `says`, else the stage it leads to. `wait.answered`
records it, the call is aborted, the note stands on the lines after the line of the way, and that
way is taken after the gates without asking anybody.

## Questions

A turn may return `{question: {question, …}}` in place of `{text}`. The sentence is checked and the
rest is handed on as it came; by agreement `comment` is text and `choices` holds up to three texts,
the first being the one recommended. `returned` has the object, `wait.began` follows, and nothing
runs until a person answers under `waits.gate` with any text that is not blank. The turn of the same
visit is then asked for again with `asked`, a list of `{question, text, note}`. The answers of the
visit hold each question before those of its gates.

Where nobody is there, `x-ofs: {unattended: true}` on a leaf, a scope stage or the blueprint says so;
the nearest one counts, and `false` turns it off again. `unattended: true` at the start holds for the
whole task whatever the file says. The input of such a turn has `unattended: true`; a question
without a text fails the task with `worker`, and beside a text it is not looked at. Gates and
waits of the factory open all the same.

## Nested scopes

A stage with `start` and `stages` is a scope stage, to any depth. The plan stays one map from
stage name to stage in which a stage directly inside a scope stage names it as `scope`, so the
scope a task is in follows from the stage it is at.

- An edge to a scope stage puts the task at the start of that scope: its start edges are judged
  by the scope's worker, calls and records there say stage `start` with `scope` naming the
  scope stage, and the snapshot's `stage` is the scope stage.
- The worker of a scope judges its start edges and the gates and edges of the stages directly
  inside it, in the session that worker has for the whole task.
- An edge to `end` inside a scope leaves it. That is one visit of the scope stage and one
  `exited {stage, visit}` record. The scope's result is the text of the last visit finished
  inside it, with what was added to it; its own gates and edges follow, judged by the worker of the scope around it.
- `entered`, `requested`, `returned`, `failed`, `gate.opened`, `gate.answered`, `wait.began`,
  `wait.ended`, `wait.answered`, `routed`, `exited` and `annotated` carry `scope` when their place lies inside a nested scope. `results`
  is one flat map of leaves and scope stages, and the 32 visits are counted for the task.

## Use from a terminal

The operator writes a launcher that wires the functions and hands over to the client.
The repository holds one, `examples/launch.mjs`, and a transcript of it, `docs/DEMO.md`; the
package ships the client and the host they use.

```sh
export OFS_HOME=~/.ofs
examples/launch.mjs start examples/snippet 'const a = 1'   # runs to the first gate, then exits
ofs read TASK                                               # snapshot; add --json for JSON
ofs watch TASK [--after SEQ]                                # the record, then live to the next pause
examples/launch.mjs answer TASK keep --gate GATE --note 'why' --by user:ana
examples/launch.mjs answer TASK 'In my own words'              # the answer to a question
ofs cancel TASK
ofs pause TASK                                              # stop its call and hold it, also over a restart
examples/launch.mjs resume TASK                             # let it go on, then follow to the next pause
ofs feed [--after POS] [--follow]                           # every task of the home
```

Each command is one process that opens the home, acts and closes it, so a task survives between
commands at any point. `answer` without a word asks at the terminal; `--gate` ties a scripted
answer to the gate that was shown. `start --unattended` says that nobody is there. A command that follows a task also stops when the task is
paused, says how to resume it and exits 0. It stops at a gate and at a question, and goes on while
a call waits, since the call runs in it. To answer a stage that waits, end that command, see with
`ofs read TASK` what it waits for and which words it takes, answer with `ofs answer TASK WORD`, and
follow the task on with the launcher. Run bare, `ofs` wires no functions: it inspects,
answers, cancels, pauses and resumes, every task is held while it is open, and `start` is refused
with `unbound`. Faults print `code`, `message`, `next` and `path`, as JSON on stderr with `--json`,
and exit 1.

## What stays with the operator

- **Functions and versions.** Change a `.version` only when tasks already started must stop
  using that function.
- **One writer.** A host holds its home through the exclusive lock SQLite keeps on
  `journal.db`, the one file the host has in a home. Any other `open()` of that home is refused
  with `conflict`, whether it comes from the same module, a worker thread, a second copy of the
  package or another process. A crashed process
  releases the home; the next open calls each pending function again with the same effect ID
  and input. Any command that keeps a home open drives all of its unfinished tasks.
- **Workspaces.** `workspace` creates the directory, the launcher removes it after the task's
  terminal event, reading the home feed from its own saved `pos`. The executor only records the
  path and passes it on.
- **Failures.** `failed` is final. `timeout`, `worker`, `limit` and `uncertain` each
  carry a `next` line; after `uncertain`, look up the named effect in the adapter before
  starting a new task.
- **A journal that stops taking writes.** When a command or the result of a call cannot be
  recorded (a full disk, a read-only volume), the host stops: the `send` in progress and every
  open `watch` reject, and every later `send` and `read` throws, with code `uncertain`. The
  terminal client prints, for example,
  `uncertain: the host stopped: the journal did not take the result of effect ID for task ID (disk I/O error)`,
  then the `next` line, and exits 1. The journal keeps the task as it stood before the write.
  Make the home writable and open it again: a pending call is made again under the same effect
  ID with the same input, so an adapter that keys its work by effect ID returns the result it
  already has, and a command sent again with the same key takes effect once.
- **Limits.** `limits.stall` and `limits.wall` are milliseconds from 1 to 2,147,483,647, fractions included (about
  24.8 days, the longest delay a Node timer keeps); any other value is refused with `invalid`.
- **Trust.** Trusted functions run with the launcher's privileges, unsandboxed. Factory files and
  model output are data: the host hands text to functions and stores text.

## Supported input

| Area | Accepted | Refused |
|---|---|---|
| Files | `factory.yaml`, every `workers/<name>/worker.md` and the prompt files the blueprint names; one YAML mapping each; CRLF normalised; raw worker body. Everything else in the tree (`skills/`, `automations/`, `runners/`, `webhooks/`, `scorers/`, `benchmarks/`) is neither read nor refused | duplicate keys, several documents, missing fences, an alias without its anchor, a path the process may not read → `invalid`; symbolic links at the root, `factory.yaml` or under `workers/` → `unsupported` |
| Version | `schemaVersion: "0.2.0"`, checked first | any other string → `unsupported` |
| Factory | `name`, `description`, `repositories` of `{owner, name}`, `secrets`, `mcpServers`, `hooks`, `networkPolicy`, `workerDefaults` (`model` or `harness`, `runner`, `secrets`, `mcpServers`, `hooks`), `blueprint` | `codeForge`, `deferred`, `agentDefaults`, `codeForges`, `cloudProviders`, `integrations`, `scorerDefaults`, a model that starts with `router:`, a missing blueprint, any `x-` key → `unsupported`; unknown plain keys, a hook source in an undeclared repository, a runner without its file `runners/NAME.yaml` → `invalid` |
| Workers | `description`, `workerRole`, `model`, `harness`, `runner`, `secrets`, `mcpServers`, `requiredRepos`, `hooks`, `networkPolicy`; exactly one foreman, which staffs the root | `extends`, `params`, `spawnableBy`, a worker's harness without `type` or `model`, a worker or runner reference with `/` → `unsupported`; zero or two foremen, no model or harness at any level, a default harness without `type` or `model`, `requiredRepos` that name no declared repository → `invalid` |
| Worker settings | For every worker the compiler resolves `{harness, runner, secrets, mcpServers, hooks, networkPolicy}` by one rule: a declared value replaces the level above whole, an omitted or null one takes it. The level above is `workerDefaults`, then the root for `secrets` and `mcpServers`; the root for `networkPolicy`; the root's hooks are appended. They are stored in the compilation and handed to `turn` as `settings`. The executor acts on none of them and loads nothing they name; `x-` keys inside a harness, an MCP server, a hook source or a network policy are handed on as written | A start whose blueprint names a worker with a harness, a runner, a network policy, or nonempty secrets, MCP servers or hooks, when `turn.enforces` lacks that name → `unsupported`, before anything is recorded. `turn.enforces` that is not an array of distinct names of the six → `open` fails with `invalid` |
| Blueprint | A root scope and inline nested scopes to any depth; leaf stages with `worker`, `prompt` as inline text or `{file: PATH}`, `inputs`, `outputs`, `gates`, `to`; scope stages with `worker`, `start`, `stages`, `gates`, `to`, `displayName`, `description`, `x-ofs`; `to` as one target or an ordered `{stage, when}` list; disconnected stages at every depth | `extends`, an `x-` key beside `file`, `displayName` or `description` on a leaf, `inputs` or `outputs` on a scope stage or on a leaf that waits → `unsupported`; a stage name used twice at any depth, a target outside the scope of its edge, `start` to `end`, an `end` its scope's start cannot reach, unknown workers, the foreman inside a nested scope, a scope stage staffed by the worker of a scope around it, a prompt file that is missing, empty, a directory, a link or under a link, or whose path as written is absolute or has a `..` segment → `invalid` |
| Gates | `prompt`, optional `when`, `outputs` as lowercase words joined by ` \| `; several words need a condition list | prose, other separators, repeated words, several words beside a single target, names that are whole numbers or `__proto__` → `unsupported` |
| Extension | `x-ofs: {before: NAME, after: NAME, contextWindow: own, folder: own, unattended: true}` on a leaf, any of the five, or `x-ofs: {wait: NAME, who: WHO}`, where `who` may be left out; `x-ofs: {unattended: true}` on a scope stage and on the blueprint; `false` there too; the names bound in `before`, `after` and `wait` ahead of start; `x-ofs: {says: LINE}` on an entry of the `to` of a leaf or a scope stage | every other value, including an empty `x-ofs:`, a bare name and extra keys, `wait` beside any but `who`, a line that is empty, broken or ends in white space, and `says` on an entry of `start` → `unsupported`; a name without a binding, or repositories without `workspace` → `unbound`; `folder` while `turn.folders` is not `true` → `unsupported` |

## Readings of points the packet left open

- A rejected call, or one that returns the wrong shape, fails the task with `worker`. A judge that returns text, or
  work that returns `yes`, is such a wrong shape, so a judgment can stand in for neither work
  nor an answer.
- A stale or unknown gate is `conflict` before the word is looked at; an undeclared word of
  any type is `answer`. Commands with fields API 1 does not list are `invalid`.
- A factory root that is a symbolic link is `unsupported`, with or without a trailing slash.
  Other files in the tree are ignored.
- The package exports `./cli` beside the host: `run(wiring, argv)` is the terminal client as a
  function, for a launcher that binds real functions. `wiring` is the `turn`, `before`,
  `after`, `wait`, `workspace` and `limits` that `open()` takes; `argv` is the command line, by default the
  process's own. It opens the home named by `--home`, runs the one command through `send`,
  `read` and `watch`, prints, closes and sets the exit code. A launcher that uses the kernel
  beside the command opens it itself and lends it: `run({kernel, human}, argv)`, with the `human`
  it gave to `open()`. The command then runs on that kernel and leaves it open. Its home is
  chosen, so `--home` is `invalid`.
- The package exports `./ofs` too: `compile(dir)` gives the plan and the workers of a factory, or
  rejects with what `start` would refuse, so whoever shows or checks a factory reads it as the
  kernel does.
- `ofs start DIR REQUEST --from TASK --stage NAME` continues a task that has ended, with the
  results it had, and enters at that stage. Each may be given alone; they are `from` and `stage`
  of the start command.
- Snapshots, events and the inputs of trusted functions are copies. Writing into one changes
  neither the task nor what a repeated call receives.
- A watcher receives progress that was reported before it caught up, in the order it happened
  among the events. A task watcher whose cursor lies beyond the last event closes when the
  task ends.
- An unbound-version hold shows on running and waiting tasks; a finished task shows its
  recorded outcome under any binding.
- A home with another journal format is refused with `unsupported` before this host creates a
  table, a row or a file of its own in it. Every open takes SQLite's lock on `journal.db` first
  and reads the format under it. SQLite's own housekeeping on open is outside the rule: when a
  journal's writer died, SQLite recovers it, which restores the last state that writer
  committed. A foreign home that was closed cleanly keeps its file list and bytes.
- The journal stores a compilation once, under the SHA-256 of its text; a task stores the hash,
  and `started` carries it as `plan`. A task whose compilation is missing from the journal or
  no longer matches its hash is refused with `unsupported`: at open while it is unfinished, at
  the operation that needs its state once it has ended. Watching loads no compilation. The same
  holds when `started` names another compilation than the task's row. A start that compiles to
  the hash of a stored row with other text is refused with `unsupported`, and the host goes on.
- The journal is format 7. A home of format 5 or 6 is raised when it is opened, and an older host then
  refuses it: a copy of `journal.db` made before is the only way back. One in which
  the plan of any task names a check, which this host does not run, is refused and stays as it was:
  finish its tasks with the older host. Every other format is refused. A home whose writer died, a commit cut off midway included, opens at its last commit
  and its pending call is made again. A journal that another tool switched to write-ahead mode is
  returned to rollback mode.
- A scope stage is held in the plan as a leaf is, with `inputs` and `outputs` null,
  its start edges as `start` in place of `prompt`, and `scope` last. Its `displayName` and
  `description` are accepted and stay out of the plan. The map lists a scope stage before the
  stages inside it.
- A `requested` record for a judgment at the start of a nested scope says `on: "edge"`, as the
  one at the root's start does.
- A task that fails at the start of a nested scope says `no condition of start held`; the
  `scope` of its `failed` record names the scope.
- A start refused for `stage` or `until` names the field in `path`. `stage` is looked at first.
- A home or journal the process may not create, read or write is refused at open as `invalid`,
  with the cause in the message.
- A blueprint or stage `worker` that starts with `warp/` is a shared worker reference and is
  `unsupported`.
- Two keys of one mapping that become the same property name are duplicates and `invalid`:
  `true` and `'true'`, a key and an alias of it, null and the empty text. A key that is a list
  or a mapping is `invalid`.
- `ofs answer --key K` without `--gate` repeats the earlier answer that carries K, whichever gate
  it was given to. The terminal client prints line breaks and tabs as they are and every
  other control character as `\xNN`.
- `data` of an `annotated` event is held as JSON writes it, and its size is that of this JSON.
- `started` of a task that continues another carries `inherited`: the first task of the chain, the
  directory of the named task, the stage it finished last and its latest results for the stages
  of the new plan. The host reads the named task once, when the command arrives. A task is loaded
  from its own events alone, so its cost is the same anywhere in a chain. When the named task
  finished no visit of its own, `last` and `results` are what it inherited itself.
- A task that continues another takes `previous` and `answers` from the stage the named task
  finished last. When the plan of the new task has no such stage they are null and `{}`. A
  condition on `start` is judged with `previous` null in a continued task too.
- A key other than `file` in a prompt object is `invalid` when the schema refuses it and
  `unsupported` when it starts with `x-`. A prompt file holds at least one byte; its text is
  pinned as it is, a final line break included.
- When no condition of a stage holds the task fails with `worker`; when the list names a line, the
  message ends with the one that was compared, up to 200 characters of it. Visit 33 fails with `limit`.
- A judgment at `start` reports stage `start` and visit 0. So does the workspace call.
- `bytes` on a `returned` event is the UTF-8 size of the JSON input handed to `turn`.
  `usage` is `null` when the function reported none.
- What a wait said last is shown over a pause; after a restart it is what `wait.began` recorded,
  until the call made again reports.
- `waiting: null` from a call that did not wait restarts the stall clock as any report does, and not
  the wall clock.
- A task that a person has answered while a call waits is `running` at once, though its next call is
  made only when the aborted one has settled.
- A progress report that is not an object throws `invalid` inside the function that made it.

## Size and checks

`npm run check` runs format, types, lint, unused code, the packet contract and the boundary
test. `npm test` runs the fault tests in `test/`. `npm run lock` runs both and then checks
`lock.json`, the hashes of the tests, the packet and the tool configurations; `docs/LOCKDOWN.md`
says what the lock holds. Measured by `tests/boundary.mjs`, nonblank
lines: engine 481 of 600, ofs 494, host 1,101, cli 308, total 2,384 of 3,000.
