# Baseline review: OFS executor

## 1. Outcome: reject

**One writer per home (DUR-3) does not hold.** After a worker thread in the owning process is refused the home, a second process can open it. It repeats the pending call, and the first host then silently overwrites the result it committed. DATA-4 is also violated.

## 2. What it does and why

It runs Open Factory Spec 0.2.0 blueprints locally, offline: compiles a factory directory, drives its stages through operator-wired functions, pauses at human gates and keeps each home in one SQLite journal. This is the usable local reference BUILD.md asks for.

## 3. Approach

| Layer | Key functions |
|---|---|
| `ofs` | `compile`, `supportedFactory`, `mapping` |
| `engine` (pure) | `reduce`, `request`, `visitGates`, `leave`, `enter` |
| `host` | `Runtime.send/#record/#dispatch/#load`, `Journal.append`, `call`, `replayEvent`, `Feeds` |
| `cli` | `run`, `follow` |

```mermaid
sequenceDiagram
  participant C as Client
  participant H as Host
  participant R as Reducer
  participant J as Journal
  participant F as Trusted function
  C->>H: send(start or answer or cancel)
  H->>R: reduce(plan, state, input)
  R-->>H: state, records, at most one request
  H->>J: append records and command in one transaction
  H-->>C: snapshot
  loop while a call is pending and the task is not held
    H->>F: call with stable effect ID
    F-->>H: result or rejection
    H->>R: reduce(result)
    H->>J: append, then dispatch the next request
  end
  Note over R,J: A gate has no pending request and waits for a human answer
  Note over H,J: On open the host replays the journal and repeats pending calls with the same effect ID
```

## 4. Tests

Run on a copy in `work/`:

- `node --test "test/*.test.mjs"`: 114 pass, 0 fail (`test-output.txt`).
- Contract: pass, also against an unpacked copy without examples.
- Boundary: pass. Engine 309 of 600 lines, total 1,910 of 3,000, matching the README.
- The nine schemas are identical to upstream.
- Reproductions in `repro/`: all four test files **fail** against the current code (`*.out.txt`).

## 5. Findings

| ID | Sev | What | Where | Repro (`repro/`) |
|---|---|---|---|---|
| F1 | P0, **DUR-3** | Refused open in a thread drops the writer lock; lost and repeated work | `src/host/journal.mjs:39` | `second-writer-thread.test.mjs`, `second-writer-overwrite.mjs` |
| F2 | P0, **DATA-4** | Alias key bypasses the duplicate check; a stage's check or a gate silently vanishes | `src/ofs/read.mjs:98` | `duplicate-key-alias.test.mjs` |
| F3 | P1, **DATA-4** | Shared worker reference refused as `invalid`, should be `unsupported` | `src/ofs/index.mjs:31,38` | `shared-worker-reference.test.mjs` |
| F4 | P1 | Rejection with `Object.create(null)` stops the whole host, again on each reopen | `src/host/calls.mjs:89` | `unprintable-rejection.test.mjs` |
| U1 | unsure, ARCH-2 | Is the `./cli` export (`run`) public surface? It has no DECISIONS.md entry | `package.json:12` | |
| F5 | P2 | CLI retry with `--key` but no `--gate` conflicts after rework | `src/cli/main.mjs:105` | |
| F6 | P2 | Terminal prints model and factory text raw, escape sequences included | `src/cli/main.mjs:187` | |
| F7 | P2 | Environment errors are reported as `invalid` with usage text | `src/cli/main.mjs:215` | |
| F8 | P2 | No test for a judge that returns text | `src/host/calls.mjs:63` | |
| F9 | P2 | Example launcher ignores `--home` | `examples/launch.mjs:11` | |

**Triggers.** F1 needs a second `open()` of the same home from a worker thread. F2 needs a deliberately aliased key.

**Fix directions.** F1: take an exclusive lock on a separate SQLite lock file before anything opens `journal.db`. F2: resolve aliases before comparing key names, or refuse alias keys.

**Gate.** The other register entries show no violation. The fixture-noun flags (`writer`, `publish`, `owner`) are ordinary domain words with no fixture-specific behaviour (DATA-2 holds).

**For the owner.** U1: does ARCH-2 cover every package export?
