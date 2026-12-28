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

## 3 · Points the contract left open

These add no operation, callback or command. Each fixes one reading of the existing text.

- **A changed binding holds a task.** Ending it would lose a task that waits for a person because an operator updated a function. The snapshot of a held task that is running or waiting therefore carries error. Clients must not take error alone to mean failed.
- **returned carries the text.** A person cannot decide at a gate without seeing the work. The journal needs the text for replay anyway.
- **visit is a number counted across the task.** It lets a function see whether an answer is older than the work it was given for.
- **Several words need conditions.** An answer that sends work back must not pass through an unconditional target.
- **failed is final.** A retry would need a second meaning for the terminal event.

## Held back

Listing tasks, starting at a named stage, settings for a stage in the factory file, a retry command and a version for each worker. A consumer that records its keys before it calls send, a factory directory for each flow, and configuration beside the operator's functions cover these today. Reopen one when two consumers show that this is not enough.
