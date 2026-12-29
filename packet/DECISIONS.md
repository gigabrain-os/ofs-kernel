# Decisions on the public surface

BUILD.md asks for two independent use cases, a rejected simpler design and a compatibility decision before the surface changes. The operations stay three and the callbacks stay three.

## 1 · A gate accepts several words and a note

- **Use cases** An owner sends a draft back with a reason. An operator declines a release without cancelling the task.
- **Rejected** One word plus cancel. Cancel ends the task, so the work and the reason are lost. Free text as the answer was rejected too, because a model would then decide what the person meant.
- **Compatibility** A gate with one word behaves as before. note is optional. answers now maps a gate name to {text,note} instead of to text. No released host exists, so there is no alias.

## 2 · Calls receive the latest result of each finished stage

- **Use cases** A publishing stage needs the text that was approved, not the approval stage's own text. A stage that undoes a release needs the version recorded several stages earlier.
- **Rejected** Passing values forward in each stage's text, which depends on every model in between repeating them. A store inside the adapter, which is a second record of the task that replay cannot reproduce.
- **Compatibility** results is an added input field. previous keeps its meaning. The plan does not change. The engine keeps at most one entry for each stage.

## 3 · A command names its sender

- **Use cases** Several people share one factory, and the record must show who approved. One factory starts a task in another, and the record must show where it came from.
- **Rejected** A list of senders kept by the caller, which is a second record that can disagree with the journal. One human object for each person, which would put users and roles in the host. Passing by to functions, because a worker or check could then treat a name as permission.
- **Compatibility** by is optional and the operations are unchanged. It replaces the word actor in the event list, which no command could supply.

## 4 · One feed for the whole home

- **Use cases** An inbox shows every task that waits for a person, whoever started it. A launcher that was down removes the workspaces of tasks that ended meanwhile.
- **Rejected** A list operation, which is a fourth operation and leaves a gap between the list and the first watch. A feed of started tasks only, which works but makes each consumer keep a watcher and a cursor for every open task. A key list kept by the consumer, which misses tasks that another client started.
- **Compatibility** watch takes null and events gain pos. watch(id) is unchanged. The order across tasks becomes part of the journal. One writer for each home already produces it.

## 5 · The journal has a format version

- **Use cases** A new host opens a home where tasks wait at a gate. An operator goes back to an older host after a newer one has written.
- **Rejected** Guessing the format from the tables, which cannot show that the meaning of a record changed. Upgrade code now, because there is no older format.
- **Compatibility** No released host exists, so the first journal has format 1. The change that first raises the number decides whether to upgrade old journals or refuse them.

## 6 · Points the contract left open

These add no operation, callback or command. Each fixes one reading of the existing text.

- **A changed binding holds a task.** Ending it would lose a task that waits for a person because an operator updated a function. The snapshot of a held task that is running or waiting therefore carries error. Clients must not take error alone to mean failed.
- **returned carries the text.** A person cannot decide at a gate without seeing the work. The journal needs the text for replay anyway.
- **visit is a number counted across the task.** It lets a function see whether an answer is older than the work it was given for.
- **Several words need conditions.** An answer that sends work back must not pass through an unconditional target.
- **failed is final.** A retry would need a second meaning for the terminal event. Decision 8 gives the retry as a new task.

## 7 · A remark on a task

- **Use cases** A person sends a message to an agent while its turn runs, and the record must show it. A person records why a task failed, or that the work was finished by hand, on the task itself.
- **Rejected** A store beside the journal for each of these, which is a second record that can disagree with the first and that replay and the home feed do not carry. One command for each kind of remark, which grows the surface with every consumer. Delivery of a message by the host, which would give the host a way into a running call.
- **Compatibility** annotate is a fourth command kind and annotated a new event type. The operations stay three and the callbacks stay three. A task's state, its calls and their inputs are the same with and without annotations. annotated is the one event that may follow a terminal event, so a client must not take the last event of a task to be its end. No released host exists, so the journal stays at format 1.

## 8 · A new task continues an ended one

- **Use cases** A task failed at review because of a passing fault, and the person wants review run again without paying for the implementation twice. A task completed, and the person wants its last stage run again after correcting a prompt.
- **Rejected** A retry command on the failed task, which gives the terminal event a second meaning and makes failed a state a task can leave. A new task with the earlier results copied into its request, which loses the sessions and the workspace and depends on a model repeating them. Reopening the task in place, which needs a rule for the visit limit and for watchers that closed at its end.
- **Entry stage** stage is a field of its own, because OFS lets an automation or a benchmark enter a stage directly without any earlier task.
- **Compatibility** stage and from are optional fields of start. started gains both, and the workspace input gains from. A task started without it behaves as before. The named task is never changed. Inherited results carry visit 0, so a function still sees that they are older than any work of the new task. No released host exists, so the journal stays at format 1.

## 9 · Where this executor stands to OFS

- **Decided** OFS fixes the configuration and the file structure, and this executor is pinned to it: every factory it accepts is a valid OFS tree, and it adds settings only under x- keys. How a factory is executed is the implementation's, except the execution rules the specification states, which are kept. Conformance belongs to the platform, layer by layer. The executor owns reading the factory and running the blueprint. Every other resource of the tree belongs to a program outside it, which names the sections and the version of OFS it implements.
- **Deviations, on purpose** Shared components (extends on workers and blueprints, with params, staffing and gate overrides) are not implemented: a blueprint is shared by copying its folder. Nested scopes are held back. A gate accepts declared words, not prose. A factory needs a blueprint.
- **Rule** Follow the specification unless there is a strong reason to diverge, and record each divergence here.

## 10 · A commit asks for the full flush, and open reads less

These add no operation, callback, command, field or event.

- **Problem** The first rule is commit before effect. SQLite's ordinary flush on macOS reaches the drive's cache and not the storage, so a power cut could lose a commit whose effect was already dispatched. Separately, open read every event of the home to find the unfinished tasks, which grows with history.
- **Flush** Every connection that writes the journal runs `PRAGMA synchronous = FULL; PRAGMA fullfsync = ON` before its first transaction, when it creates the journal and when it opens one. There is no test for the system in the host: SQLite applies fullfsync where the system has it and ignores it elsewhere. If either statement fails, open fails like any other fault of the journal file. The host acknowledges a commit and dispatches what depends on it only after SQLite's commit has returned. What the system and the drive then do is outside the executor.
- **Open** A task has ended exactly when its last event that is not annotated is completed, cancelled or failed. Open decides which tasks are unfinished from that one event of each task and need not read the other events of an ended task. Unfinished tasks are replayed and checked at open as before; an ended task is replayed and checked when it is read, as before. An empty home and a home with no ended task open as before. A task that has no event other than annotated, which the host never writes, counts as unfinished and is refused by the same check.
- **A damaged journal** in which an event other than annotated follows a terminal event is therefore handled by the existing rule and needs no new one: the task counts as unfinished, is replayed at open, and open fails with unsupported for the whole home, naming the task and the event that does not replay, before any function is called. Where a later terminal event hides the fault, the task is refused when it is read. Nothing is repaired and nothing is written.
- **Compatibility** The journal stays format 1. No stored record changes, and every journal that opened before opens now.
- **Tests** In the journal's own test, on the connection the journal writes with: fullfsync and synchronous have the values above after creating a journal and after reopening it. With otherwise valid journals, contiguous in seq and rising in pos: for each of completed, cancelled and failed, one more event that is not annotated makes open fail with unsupported while another task waits at a gate, and no function is called; the same journal with only annotated events after the end opens, and the remarks are on the feed.
- **Measured, for information** With the full flush a raw commit on the test machine took about 14 ms instead of 0.12 ms, which is about 0.3 seconds over the 19 commits of a typical task. `kernel-analysis/` in the platform workspace holds the workload.

## 11 · A compilation is stored once

- **Words** The compilation of a factory is the object the compiler returns for it today, unchanged by this decision: the plan, every worker under workers/ with its prompt and model binding, and the declared repositories. This decision adds nothing to it: not the path of the factory directory, not the version of a bound function.
- **Problem** Every task stored its own copy of its compilation, 12 KB for a small factory, though tasks started from the same files have the same one. Prompts in files and larger blueprints make it larger.
- **Decided** The journal stores a compilation once. Its text is JSON.stringify of that object, with no replacer and no indentation. The compiler is deterministic and already keeps what is ordered in arrays, so the same factory files give the same text. Its hash is the SHA-256, in lowercase hex, of the UTF-8 bytes of that text. In place of its copy of the compilation a task stores the hash. Everything else a task stores, the versions of its bound functions included, is unchanged. Two tasks share a stored compilation exactly when their texts are byte for byte equal; an edit of the factory that changes nothing the compiler returns stores nothing new.
- **Writing** The compilation is written in the transaction that commits started, and only when no row has its hash. When a row has it, its text must be the text about to be stored; if it is not, the stored row is damaged, the start fails with unsupported, and nothing is written or dispatched. A repeated key is answered from the recorded command before anything is compiled, as today. A refused start and a repeated key store nothing. A stored compilation is never changed or removed.
- **Reading** Whenever the host loads what a task is pinned to, the row its hash names must exist and the SHA-256 of the row's text must be that hash. Otherwise the load fails with unsupported, like a journal that does not replay, naming the task. For an unfinished task that is at open, for the whole home, before any function is called. For an ended task it is when an operation first needs its state (read, annotate, a start that continues it, a repeated key), it fails that operation only, and nothing is written. Watching events loads no compilation.
- **Seen from outside** started gains plan, the hash, on both feeds. The task has one stored reference to its compilation and plan on started is that reference or equals it: a journal in which they differ, or in which started has no plan, fails the load like a compilation that does not match its hash. Equal values mean equal compiled data and say nothing about bound functions or the machine. Use cases: a page that groups tasks by what they were compiled from and marks where it changed; a benchmark that must show all its trials ran on one compilation. Neither consumer exists yet; the owner decided on 2026-12-29 to add the field before the surface is frozen. Rejected: a client hashing the factory directory itself, which names files and not what the executor compiled from them, and can differ from it after an edit. Nothing else in the API changes.
- **Rejected** Compressing rows, which stops ordinary SQLite tools from reading the journal. Sorting keys before hashing, which is more code and could reorder what must stay ordered. One row for each factory directory, because a directory changes and a task keeps what it started with.
- **Compatibility** The tables change, so the journal is format 2. A host of this version refuses a journal of format 1 with unsupported, as the format rule says, and upgrades nothing: no released host has written one.
- **Tests** A property over sequences of starts, edits of factory files (some that change the compilation, some that change only a comment) and restarts: the stored rows are exactly the hash and text pairs of the starts that were committed, computed in the test with its own SHA-256 over the text compile returned; with every task at a gate or ended, each task after a restart has the snapshot and the events it had before. Cases: a refused start and a repeated key add no row; two tasks from one compilation under different bound versions share a row and each keeps its versions; plan on started is 64 lowercase hex characters, equal for two tasks exactly when their compilations are, and the same after a restart; a changed row text and a removed row each fail with unsupported, at open while the task is unfinished (with another task in the home that has a call pending, and no function called) and at read once it has ended; a start that compiles to the hash of a changed row is refused with nothing written and no function called; a journal whose started names another stored compilation than the task runs on fails the load.

## 12 · Worker settings are resolved here and enforced elsewhere

- **Use cases** A turn function that runs real agents picks the harness, the secrets and the MCP servers of the worker it is called for. A confinement program wrapped around it reads that worker's runner and network policy. Both need the value after inheritance, as it was when the task started. Neither exists yet: the owner decided on 2026-12-29 to settle this before the surface is frozen, and this entry is the record that the rule of a working consumer first was set aside for it.
- **Decided** The compiler resolves the settings of OFS §4 for each worker, stores them in the compilation and hands them to turn as settings. The executor gives them no meaning, runs nothing and loads nothing they name. A factory names MCP servers and hook directories as data; only a turn function that the operator wired, and that says it enforces them, receives a factory that has any.
- **Refusal** turn names what it enforces in .enforces, and a start that needs more is unsupported before any call. Without this a simple turn function would silently ignore a network policy.
- **Narrowed on purpose** A harness must be whole and replaces whole; the sparse override is refused, and a worker that declares a harness inherits nothing of the default one. agentDefaults, a deprecated alias, is refused. requiredRepos is checked and not handed on. Hook paths are not judged here, so for hooks the claim of decision 9, that every accepted factory is valid, holds only together with a function that enforces them. What a runner file or a hook directory contains is not pinned here: the declaration is, and the program that uses them records what it ran with.
- **Rejected** Leaving the fields to each turn function, which makes each implement inheritance, lets two disagree and unpins the values. Reading runner files, hook directories or skills in the executor, which would make it load what it cannot judge. Holding a task at open when .enforces shrank, which the version rule already does.
- **Compatibility** turn input gains settings and turn may carry .enforces. Settings are part of the compilation from the first journal of format 2, which no released host has written without them. BUILD.md asks for a working consumer before a feature; this decision is the recorded exception, for these two additions only, and every ceiling there still holds. A factory that declares none of these settings starts as before with any turn function.
- **Tests** A table of literal factory and worker declarations, each with the expected model, settings or error written out by hand, covering: omitted, null, [] and {} at each level; root fallback for secrets and mcpServers; a worker model over a default harness and the reverse; a worker harness without type or without model; hooks with and without a worker list, with [] and with a root list; a hook source and a requiredRepos entry that name no declared repository; requiredRepos absent from the settings handed on; a runner that is missing, a directory, named only NAME.yml, or reached through a symlink, and a runner file holding text that is not YAML, which still compiles. For each name of .enforces, one fixture that needs only that name: refused without it, naming worker and setting, with the journal unchanged and no function called, and started with it. networkPolicy {} needs the name. A worker the blueprint does not name needs nothing. A missing, a non-array, a repeated and an unknown name in .enforces, each with its result. Two missing names in one factory: the message names the first by the stated order. A repeated key after the settings were edited returns the old task. A turn function that rejects a call for a value it cannot honor: the task fails with its reason, no agent was started, and nothing is dispatched again after a restart. Captured turn inputs carry the expected settings for two workers, for work and judge, across visits and for a call repeated after a restart; after an edit of the settings the old task keeps its plan hash and values and a new start gets the new ones.

## Held back

Nested scopes, settings for a stage in the factory file and a version for each worker. Imports (imports/ALIAS.yaml), every use of extends and every reference of the form ALIAS/NAME. A factory directory for each flow, and configuration beside the operator's functions cover these today. Reopen one when two consumers show that this is not enough.
