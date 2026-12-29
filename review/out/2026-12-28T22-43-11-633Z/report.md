# Baseline review of the OFS executor

## Outcome: **reject**

Confirmed register violations. The worst (AUTH-4): editing a returned snapshot lets an undeclared word satisfy a gate, and the home then refuses to reopen.

Violated: **AUTH-4, ENG-4, DUR-2, DUR-5, DATA-4, PROC-4, PROC-6**. Unsure: ARCH-2, ARCH-5.

## What it does and why

It is a small local reference executor for OFS 0.2.0 blueprints (`BUILD.md`). It runs a factory directory stage by stage through operator-wired functions, stops at human gates and survives restarts.

## Approach and key functions

| Part | Role | Key functions |
|---|---|---|
| `src/ofs` | Factory tree to plain plan | `compile`, `supportedFactory`, `readWorkers` |
| `src/engine` | Pure reducer, one outstanding request | `reduce`, `request`, `answer`, `leave`, `enter` |
| `src/host` | SQLite journal, replay, calls, feeds | `Runtime.send`, `#load`, `#record`, `#perform`, `call`, `Feeds`, `Journal` |
| `src/cli` | Terminal client | `run`, `follow` |

## Tests (Node 24.20.0)

| Run | Result |
|---|---|
| `test/*.test.mjs` | 83 pass, 0 fail |
| `packet/tests/contract.mjs` | all 8 groups ok |
| `packet/tests/boundary.mjs` | ok: engine 309, total 1,604 nonblank lines |
| Demo re-run | matches `docs/DEMO.md` apart from IDs and paths |
| `repro/*.test.mjs` | **13 of 13 fail**, as intended (`repro/output.txt`) |

Run the reproductions from the repository root:

```sh
node --no-warnings --test "review/out/2026-12-28T22-43-11-633Z/repro/*.test.mjs"
```

The green suites miss all of these.

## Findings

### P0

| ID | Entry | Defect | Where | Fix direction |
|---|---|---|---|---|
| F02 | AUTH-4, ENG-4 | Snapshot `gate` is live state: an edited word list is accepted and the home won't reopen. Needs a client that mutates the snapshot. | `runtime.mjs:303` | Return a copy |
| F01 | DUR-2, ENG-4 | `input.answers` is live state: a function that edits it changes the input of a resumed call | `runtime.mjs:288` | Clone the whole input |
| F03 | | Finished tasks report `error: unbound` (visible in the demo) | `runtime.mjs:305` | Apply `held` only to running or waiting |
| F04 | DATA-4 | `x-ref:` and unresolved aliases are refused with no `code` | `profile.mjs:61`, `read.mjs:81` | Check the shape; wrap `toJS` |
| F05 | DUR-5 | A foreign-format WAL journal is rewritten before refusal (narrow) | `journal.mjs:26` | Read the version without write access |
| F06 | | Slow watcher loses progress when the task ends (narrow) | `feeds.mjs:124` | Drain progress before ending |

### P1

| ID | Defect | Where |
|---|---|---|
| F07 | `stall: Infinity` or a 30-day `wall` times out every call after 1 ms; the task fails for good | `index.mjs:40` |
| F08 | `watch(id, after)` past the terminal seq of a running task never closes | `feeds.mjs:116` |
| F09 | Symlinked factory root accepted with a trailing slash | `read.mjs:66` |
| F10 | CLI emits `ERR_PARSE_ARGS_*` codes | `cli/main.mjs:203` |
| F13 | No test for a workspace change holding a task without a directory (unreproduced: behaviour is correct) | `test/host.test.mjs:309` |

### Other violations

- **F11 (PROC-6):** README is wrong on size (723 and 1,604 measured, 724 and 1,605 stated), on `x-ref` refusals and on symlinked roots.
- **F12 (PROC-4):** four documented readings have no test (`README.md:88-99`): rejected check, rejected workspace, stale gate with a bad word, non-object report.

### Questions for the owner

- **F14 (ARCH-2):** is the `./cli` export (`run`) public surface? If so, it needs a decision entry.
- **F15 (ARCH-5):** must `docs/DEMO.md` ship? README points to it and to `examples/`, and the package has neither.

### P2 notes

F16 silent empty worker binding · F17 `lstat` errors read as "absent" · F18 `limits: null` throws a raw TypeError · F19 `import.meta.main` needs Node 24.2 · F20 task registered before its journal write · F21 example adapter writes non-atomically · F22 demo made on Node 22. Detail is in `findings.json`.

## Register entries with no violation found

AUTH-1, AUTH-2, AUTH-3, AUTH-5, ENG-2, ENG-3, ENG-5, ENG-6, DUR-1, DUR-3, DUR-4, DUR-6, DATA-1, DATA-2, DATA-3, DATA-5, PROC-5. PROC-5 has no earlier assertions to compare in a baseline review.

The DATA-2 flags are ordinary words: "single writer" (`journal.mjs`), `feeds.publish` (`runtime.mjs`) and the OFS repository field `owner` (`profile.mjs`).

## Order of commit and dispatch

```mermaid
sequenceDiagram
    participant C as Client
    participant H as Host
    participant R as Reducer
    participant J as Journal
    participant F as Trusted function
    C->>H: send(command, authority)
    H->>H: check authority, then key
    opt start
        H->>H: compile factory, pin versions, recheck key
    end
    H->>R: reduce(plan, state, input)
    R-->>H: state, records, at most one request
    H->>J: one transaction: records, command key, pinned plan
    H->>H: update state, abort superseded call, publish events
    H-->>C: snapshot
    Note over H,F: next event loop turn, skipped if held or already running
    H->>F: call with effect ID and input
    F-->>H: report(data) goes to live watchers only
    F-->>H: result, rejection or timeout
    H->>R: reduce(returned, prepared or failed)
    H->>J: append records before advancing
    Note over H,J: On restart the host replays the journal and calls the pending effect ID again
    Note over C,R: A gate leaves no request until a human answer arrives
```
