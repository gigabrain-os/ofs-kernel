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
- **failed is final.** A retry would need a second meaning for the terminal event.

## Held back

Starting at a named stage, settings for a stage in the factory file, a retry command and a version for each worker. A factory directory for each flow, and configuration beside the operator's functions cover these today. Reopen one when two consumers show that this is not enough.
