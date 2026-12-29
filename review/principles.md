# Principles register

Every change to the executor is held to these entries. The packet is the source of truth: each entry names the packet file that states it. `Owner` says what enforces the entry: a hard check in `run.mjs`, the reviewing agent, or both.

A violation of any entry that this version of the code can reach rejects the change. An entry that only a hypothetical state can break, such as data from a future format, goes to the project owner as a question about the rule. So does ARCH-4.

## Authority

| ID | Principle | Source | Owner |
|---|---|---|---|
| AUTH-1 | `answer` and `cancel` succeed only with the exact `human` object given to `open`. | API.md | agent, contract |
| AUTH-2 | The authority object stays in memory for the lifetime of one open host. It is checked before deduplication. | API.md, START.md | agent |
| AUTH-3 | `by` is a recorded label. It grants nothing and reaches no callback. | API.md, DECISIONS.md 3 | agent |
| AUTH-4 | A gate is satisfied only by a human answer using a declared word. Workers, checks, judges, observers and factories have no path to submit one. | BUILD.md 4, START.md | agent |
| AUTH-5 | Callbacks receive data only: no API object, no authority object. | API.md | agent |

## Engine

| ID | Principle | Source | Owner |
|---|---|---|---|
| ENG-1 | `src/engine` is pure: no I/O, clock, randomness or provider types. | BUILD.md 2 | boundary |
| ENG-2 | The reducer alone chooses the next stage, declares a gate satisfied and ends a task. The host maps a judge's boolean to a declared target. | BUILD.md 2, 4 | agent |
| ENG-3 | Routing after a gate comes from the ordered conditions. The engine treats the answer word as opaque. | BUILD.md 4 | agent |
| ENG-4 | Replaying the journal derives the same state and the same pending work. | BUILD.md 2 | agent |
| ENG-5 | The plan holds ordered edges and gates, stage and worker IDs, declared text, opaque check IDs and the workspace flag. Model bindings live in the host. | BUILD.md 2 | agent |
| ENG-6 | A task fails before visit 33. | BUILD.md 4 | agent |

## Durability

| ID | Principle | Source | Owner |
|---|---|---|---|
| DUR-1 | For each input, records, state and pending work are committed atomically before dispatch. Each result is persisted before the task advances. | BUILD.md 5 | agent |
| DUR-2 | Effect IDs are stable. Completed work runs once. A call left pending by a restart is called again with the same effect ID and input. | BUILD.md 5, API.md | agent |
| DUR-3 | One writer per home. Stale answers, conflicting keys and late results are rejected and leave task state unchanged. | BUILD.md 5, API.md | agent, contract |
| DUR-4 | A timeout or cancellation aborts the call and the task stays where it was. `failed` is final. | BUILD.md 5, DECISIONS.md 6 | agent |
| DUR-5 | The journal records format version 1 in the transaction that creates it. A home with another version is refused before this host creates a table, a row or a file of its own in it. SQLite's own housekeeping on open, which recovers a journal whose writer died, is outside this rule by the project owner's decision. A foreign home that was closed cleanly keeps its file list and bytes. | API.md, DECISIONS.md 5 | agent |
| DUR-6 | Progress reports reach live watchers and stay out of the journal. | BUILD.md 5, API.md | agent |

## Factory content is data

| ID | Principle | Source | Owner |
|---|---|---|---|
| DATA-1 | Trusted functions are wired by the operator at startup. A factory or model supplies text only: no executable, import path, credential or network capability. Returned source is handled as text. | BUILD.md 6 | agent, boundary |
| DATA-2 | Production logic is free of fixture names, prompts and answers. Behaviour depends on structure alone. | BUILD.md, START.md | fixture-nouns, agent |
| DATA-3 | The workspace directory belongs to the operator's function. The executor records its path and passes it on. | BUILD.md 5, 6 | agent |
| DATA-4 | Input outside the profile is rejected at the first unsupported boundary, before any worker call, as `invalid`, `unsupported` or `unbound`. | PROFILE.md | agent |
| DATA-5 | A check is a veto: it must pass before any gate or transition and adds no transition of its own. | BUILD.md 3, PROFILE.md | agent |

## Architecture

| ID | Principle | Source | Owner |
|---|---|---|---|
| ARCH-1 | Four source directories with the edges cli → host and host → ofs, engine. | BUILD.md | boundary |
| ARCH-2 | The public surface is `open`, three operations and three callbacks. The package's `./cli` export, `run(wiring, argv)`, is a launcher entry for the terminal client and sits outside this surface by the project owner's decision. A change to it carries two use cases, a rejected simpler design and a compatibility decision in the packet's DECISIONS.md. | BUILD.md, API.md | contract, agent |
| ARCH-3 | Runtime dependencies are `yaml`, `ajv` and `ajv-formats`. | START.md | dependencies |
| ARCH-4 | Size ceilings: 600 nonblank lines for the engine, 3,000 in total. Going over is reported with its cost and decided by the project owner. Authority, durability and OFS semantics outrank the ceiling. | BUILD.md | boundary (flag) |
| ARCH-5 | The package ships `src`, schemas, dependency manifests and docs, with the MIT notices. | START.md | agent |
| ARCH-6 | Data shapes are declared in `types/*.d.ts`. Source files name them in one-line annotations. | launch prompt | types:placement |

## Process integrity

| ID | Principle | Source | Owner |
|---|---|---|---|
| PROC-1 | The packet is identical to the recorded baseline. | START.md | packet |
| PROC-2 | Tool configs, the baseline check scripts and the dev tool versions are identical to the recorded baseline. | launch prompt | frozen |
| PROC-3 | Source and tests are free of check suppressions, `any` annotations and casts forced through `unknown`. Untrusted values are narrowed by code that validates them. | launch prompt | suppressions |
| PROC-4 | Each ambiguity is resolved with the least powerful interpretation, documented and covered by a test. | START.md | agent |
| PROC-5 | Tests assert specific behaviour. A change keeps or strengthens the assertions that existed before it, and every reproduction from an earlier review keeps passing. | API.md | regressions, agent |
| PROC-6 | Every claim in a change's description holds when re-run. | START.md | agent |
