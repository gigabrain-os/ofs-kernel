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

## 10 · A commit reaches the storage

- **Problem** The first rule is commit before effect. On macOS an ordinary flush reaches the drive's cache, not the storage, so a power cut could lose commits whose effects were already dispatched, and could damage the file.
- **Decided** A commit is not reported, and no effect is dispatched, before its bytes are on the storage. On macOS the journal asks for the full flush. Other systems are unchanged.
- **Cost** About 0.3 seconds a task on macOS, measured. Accepted: it is invisible beside the time of a turn.
- **Open at a home** reads the last event of each task, not every event. A journal in which the terminal event of a task is not its last event, other than annotated events after it, is refused as one that does not replay.
- **Test** What can be tested without cutting power: that the journal opens with the full flush requested on macOS, and that a journal with an event after a terminal event is refused at open.

## Held back

Nested scopes, settings for a stage in the factory file and a version for each worker. A factory directory for each flow, and configuration beside the operator's functions cover these today. Reopen one when two consumers show that this is not enough.
