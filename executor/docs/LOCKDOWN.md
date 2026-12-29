# Lock-down run log

Phase 1 of the lock-down and descent brief. No file under `src/` changed in this phase.

## Plan as approved

The owner approved the plan at stop 1 with these changes:

- **Mutation testing moves to after the descent.** A full run takes hours and is work for a
  night. StrykerJS is installed and configured (`npm run mutate`), and no run was made. So this
  phase has no mutation score, no survivor list and no deletion candidates decided by mutants.
- **No test was removed.** The brief asks for proof that every mutant a removed test killed is
  still killed. Without a mutation run there is no such proof, so nothing was removed. Three
  tests were rewritten in place; see below.
- **Clocks instead of timeouts and waiting** (owner, during the phase). Tests that depend on
  time run on `node:test` mock timers, and tests that wait for the host yield turns of the
  event loop instead of sleeping.
- The owner refreshes `review/baseline.json` after the new dev dependencies are installed.
- Java was installed for the TLA+ step. Review output folders stay uncommitted.

## Baseline (before any change)

| Check | Result |
|---|---|
| `npm run check` | pass |
| `npm test` | 144 of 144 pass, 2.4 s |
| `node review/run.mjs check` | every check passes; `fixture-nouns` is a flag, not a failure |

| Layer | Nonblank lines |
|---|---|
| engine | 309 |
| ofs | 429 |
| host | 943 |
| cli | 282 |
| total | 1,963 |

Coverage of `src` (node's built-in coverage): 97.13% lines, 90.22% branches, 98.10% functions.

## Tests that reached past an entry point

Tests may import the host's `open`, the CLI, the engine's `reduce` and the compiler's `compile`.
Three places reached further. Each was rewritten, and none was removed.

| Test | Reached | Now |
|---|---|---|
| `host.test.mjs`, replay equivalence | `replayEvent` from `host/replay.mjs`, `request` from the engine | Folds the journal's events through `reduce` itself: an event the reducer did not announce is the next input, and every record must match the journal. Same assertions, plus one more: no record is left over. |
| `host-faults.test.mjs`, busy second writer | `Journal` from `host/journal.mjs` in the holder process | The holder is a host opened with `open()` that commits 400 KB results task after task. Checked against the fault it reproduces: on the reviewed snapshot `review/snapshots/2026-12-29T00-48-34-919Z` the rewritten test fails with `{conflict: 235, unsupported: 65}`, as the original did. |
| `engine.test.mjs`, waiting task | `request` from the engine | Uses the `request` that `reduce` returns. |

After this, tests import only `reduce`, `compile`, `open` and the CLI's `run`, or start the CLI
as a process.

One thing outside my reach still pins a file: the review's own reproduction
`review/out/2026-12-29T00-48-34-919Z/repro/busy-home-conflict.test.mjs` imports
`src/host/journal.mjs` and constructs `Journal`. `review/` is not mine to change, and
`review/run.mjs check` runs that reproduction. It is a decision for stop 3.

## Tests added

All properties run under one fixed seed (`test/property.mjs`, 20261228), so the lock gives the
same answer every time. `OFS_SEED=n npm test` explores another seed. When a property fails,
fast-check prints the seed, the path and the shrunk case.

| File | What it holds |
|---|---|
| `engine.property.test.mjs` | 600 generated plans, each with 300 drawn inputs: results, declared and undeclared words, stale and repeated inputs, stale gates, a second start, a cancel and a failure at drawn points. A walk follows every record and holds it to the plan: gates in source order, nothing past an open gate, a transition only along a declared edge and only on the first true condition, a request as the last record, effect IDs in sequence, sessions per stage, the latest result of each stage with the answers of that visit only, end returning the last output, no visit 33. Each refusal has the code the packet names and leaves the state as it was. The reducer is deterministic and does not write into its input. Folding the inputs, and folding the records as a journal would, both give the same state and request. The run must reach every way a task can end. |
| `ofs.property.test.mjs` | 150 generated factories inside the profile compile to exactly the plan, workers and repositories their files declare. 400 times, one of 40 changes is applied to a generated factory and the host refuses the start with the code the packet names for it; the unchanged factory is `unbound` on a host without workspace and check. No function is called and no task begins. Every one of the 40 changes must have been applied at least once. |
| `host.property.test.mjs` | 150 generated command sequences of up to 30 steps against a model: two factories whose every step is known, a table of keys, and the order of refusals API 1 gives (shape, then authority, then key, then task, then gate, then word). Steps are starts, answers with the right, a wrong, no and an earlier host's authority, cancels, exact repeats, reused keys, malformed commands, a factory that is not there, and close-and-reopen, also directly after a command. After each step the snapshot and the events of the task equal the model, seq is contiguous, pos rises, a replay from a drawn cursor equals what the live feed delivered, and nothing else was committed. At the end the home feed replays what it delivered live, watch closes after a terminal event, and no effect did its work twice. |
| `crash.test.mjs` (extended) | The existing harness now takes any factory and any gate answers. Four generated runs (workspace or not, one to three stages, checks, rework to a drawn stage) are each killed at every committed event and before and after every call, restarted, and compared with the uninterrupted run: same journal, same feed, each effect's work done once, a repeated call with the same effect ID and input. 144 crash points beside the 33 of the fixed run. |
| `model.test.mjs` | The five traces of the TLA+ model, replayed on the host. See below. |

## Model

`model/Host.tla` (106 lines) is the protocol between one home, the hosts that open it and the
adapter: commit before going on, crash at any step, a call made again under the same effect
ID, one writer, and answers that name a gate and come from a sender. Each guard is a constant.
`npm run model` (`TLA_JAR=/path/to/tla2tools.jar`) checks it with TLC six times:

| Guards | Result |
|---|---|
| all on | 170 distinct states, all five invariants hold |
| without `CommitFirst` | `NothingOnUnpersisted` is violated: Open, Dispatch, Run, Settle, Dispatch |
| without `SameId` | `NoEffectTwice` is violated: Open, Dispatch, Run, Crash, Open, Dispatch, Run |
| without `OneWriter` | `OneRecordEach` is violated: both hosts open, both settle the same call |
| without `OwnGate` | `OnlyItsOwnGate` is violated: an answer that names another gate is taken |
| without `HumanOnly` | `OnlyTheHuman` is violated: an agent's answer is taken |

`test/model.test.mjs` replays each trace on the host and ends on the invariant: the second call
is made only after the first result and the second request are committed; the call after a
crash carries the first call's effect ID and input; the second open is refused; the answer for
another gate is `conflict`; the answer without the human object is `forbidden`.

The model is outside the lock, because the lock must run without Java. Its file is in the
manifest.

## Time in tests

| Test | Before | Now |
|---|---|---|
| stall timeout | real 40 ms limit | mock clock: still running at 39 ms, `timeout` at 40 ms |
| stall clock restarted by progress, wall limit | real 400 ms with a 15 ms interval | mock clock: eight reports 50 ms apart keep a 60 ms stall clock alive, the wall ends the call at 400 ms, and exactly eight progress items reach the watcher |
| "a held task dispatches nothing" (three places) | sleep 20 ms | ten turns of the event loop |
| watcher beyond the last event | 500 ms guard | fifty turns |
| `waitFor` | polls every 5 ms | polls every turn |

One test keeps real time on purpose: "the longest limit a timer can keep leaves a short call
alone". Its fault is that Node runs a delay beyond a timer's range as 1 ms, which a mock clock
does not reproduce. It waits 20 ms.

The three long property tests and the crash children carry a time limit. It is a guard for a
host that stops delivering, costs nothing when the test passes, and turns a hang into a failure.

## Does the lock catch faults: a check by hand

There is no mutation run in this phase, so I changed a scratch copy of `src` by hand, one
change at a time, and ran the new tests and `host.test.mjs` against each. This is a spot check
of the new tests, not a mutation score.

38 changes: 14 in the engine, 14 in the host, 10 in the compiler. They cover the visit limit,
gate order, the first true condition, the terminal state, stale gates and effects, undeclared
words, sessions, results and answers, the check veto, the workspace call, authority, key
conflicts and repeats, replay cursors, double dispatch, late results, the sender, the stall and
wall clocks, gate words, reachability, the version, model inheritance, the foreman rules and
other OFS resources.

| Outcome | Count | |
|---|---|---|
| A test fails | 35 | |
| The suite hangs until its time limit | 2 | Both are replay cursors off by one (`feeds.mjs` replay bound, `journal.mjs` home page). A watcher then waits for an event that never comes. |
| Survives | 1 | `feeds.mjs`: `>` to `>=` on a live item against the cursor. No live item can sit exactly on the cursor, so I read it as equivalent. Listed below for the descent. |

The first pass had four more survivors. Each was a hole in the tests, and each is closed:

| Change that survived | What the packet asks | Test that now fails on it |
|---|---|---|
| A new result of a stage keeps the answers of the stage's earlier visit | API.md: answers are those "for that visit" | the engine property holds `results` to the walk |
| The host dispatches although a call of the task is running | BUILD.md 5: never repeat work, one outstanding request | `host-faults.test.mjs`, "an answer sent the moment a host opens starts the next call once" |
| A finished task stays among the unfinished ones | API.md: watch closes after the terminal event | the host property: a watcher that reconnects after the terminal event closes |
| Two foremen are accepted when the first by name is the root's | PROFILE.md: one effective foreman | the compiler property: "a second foreman in a new worker" |

## Result

| | Baseline | Locked |
|---|---|---|
| Tests | 144 | 155 |
| `npm test` | 2.4 s | 5.3 s |
| Lines covered in `src` | 97.13% | 97.75% |
| Branches covered in `src` | 90.22% | 91.63% |
| Source size | 1,963 | 1,963 (unchanged) |

The lock is `npm run lock`: format, type placement, types, lint, unused code, the packet's
contract and boundary scripts, every test with the properties, then `node lock.mjs verify`.
`lock.json` holds a hash of every file under `test/`, `model/` and `../packet/`, of
`types/test.d.ts`, `lock.mjs`, the Stryker, Biome, knip, TypeScript and oxlint configurations,
and of the scripts and dependencies in `package.json`. `npm run lock:write` records them again.

## Known failures

None. No new test failed against the unchanged source.

## Not required by a test today: for the descent to try first

No mutants were run, so these come from coverage and from reading. Each is code no test reaches
or holds, with my reading of whether the packet asks for it. They are candidates, not decisions.

| Where | What | Packet |
|---|---|---|
| `engine/reduce.mjs` 96-98, and every `throw broken(...)` | consistency guards for a plan and state that disagree | not asked for; the plan is pinned and the journal replays |
| `engine/reduce.mjs` 133-134 | input for a task that has not started | not reachable through the host, which finds the task first |
| `engine/reduce.mjs` 183-185 | a `prepared` result for a call that is not a workspace call | the host builds the input from the request kind |
| `host/replay.mjs` 42, 67-70, and the field-by-field `inputOf` | a journal whose events and plan disagree | not asked for |
| `host/runtime.mjs` 32-34 | closing the journal when loading fails at open | not asked for, but it frees the home |
| `host/runtime.mjs` 312-317 | a pinned plan without the worker a stage names | the compiler already refuses that factory |
| `host/feeds.mjs` 91-94 | `after` that is not a whole number | API 1 says nothing; reached by no test |
| `host/feeds.mjs`, `> subscriber.cursor` on live items | a live event at or before the cursor | looks unreachable except for the cursor beyond the end, which has its own test |
| `host/journal.mjs` 39-41, 186 | SQLite failing to open the file, and other SQLite errors | README reading, no test |
| `cli/main.mjs` 110-112, 265-267, 298-305 | answer with no gate, the observer's turn body, the prompt at a terminal | BUILD.md asks to hand-test the terminal path |

## What was run and what was not

- Run: `npm run check`, `npm test`, the contract and boundary scripts, coverage, TLC on the
  model in all six configurations, the property tests under 12 other seeds, the hand changes
  above.
- Not run: StrykerJS (moved to after the descent by the owner).
- `node review/run.mjs check` fails its `frozen` check until the owner records the new dev
  dependencies with `node review/run.mjs baseline`.
