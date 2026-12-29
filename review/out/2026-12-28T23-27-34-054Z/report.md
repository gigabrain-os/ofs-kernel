# Review: OFS executor baseline (core risk)

## Outcome: reject

**DUR-3 is violated: one writer per home does not hold.** After the owning process has a second `open()` refused, another process can open the same home and re-run a call that is still open.

## What it is and why

A local executor for OFS 0.2.0 blueprints. It runs a factory stage by stage through functions the operator wires, pauses at human gates and survives restarts from a journal. This is the first review of the whole thing.

## Approach

| Part | Key functions |
|---|---|
| Pure reducer (`src/engine`) | `reduce`, `request`, `answer`, `settle`, `leave`, `enter` |
| Factory compiler (`src/ofs`) | `compile`, `supportedFactory`, `readWorkers` |
| Host (`src/host`) | `Runtime.send`, `#record`, `#dispatch`, `#load`, `Journal.append`, `call`, `Feeds` |
| Client (`src/cli`) | `run`, `follow` |

## Tests run (macOS, Node 24.20.0)

- `npm test`: 102 pass. Contract, boundary (1,871 lines of 3,000) and `npm run check`: pass. Contract on the unpacked package: pass.
- Reproductions: all 8 files fail against the current code, as intended.
- Two deliberately broken copies passed every test (F9, F10).
- `executor/` and `packet/` are unchanged.

Run a reproduction from the repository root:
`node --no-warnings --test review/out/2026-12-28T23-27-34-054Z/repro/<name>.test.mjs`

## Findings, most severe first

| ID | Rank | Finding | Where | Repro |
|---|---|---|---|---|
| F1 | **P0, DUR-3** | Refused second `open()` releases the lock | `journal.mjs:141` | `single-writer`, `double-dispatch` |
| F2 | P1, DATA-4 | Gates `true` and `'true'` merge: a human gate disappears | `read.mjs:96` | `gate-names` |
| F3 | P2, PROC-6 | README: limits below 1 ms refused. `0.5` is accepted | `README.md:80` | `readme-limits` |
| F4 | P2, PROC-3 | `any` annotations in tests | `test/support.mjs:112` and 4 more | none needed |
| F5 | P1 | Finished snapshot of a held task still says `unbound` | `runtime.mjs:343` | `held-cancel` |
| F6 | P1 | CLI `answer --key` retry without `--gate` gives `conflict` | `main.mjs:104` | `cli-retry` |
| F7 | P1 | Example launcher exits 13 after `read` | `launch.mjs:73` | `launcher-exit` |
| F8 | P1 | Full disk reported as "cannot rollback" | `journal.mjs:71` | `disk-full` |
| F9 | P1 unreproduced | Separate child session per stage is untested | `reduce.mjs:78` | `mutants.sh` |
| F10 | P1 unreproduced | Absolute workspace path is untested | `calls.mjs:56` | `mutants.sh` |

**For the owner (U1, ARCH-2):** does the `./cli` package export count as public surface? It has no entry in DECISIONS.md.

**P2 notes:** unhelpful "must be string" schema error (N1); live watchers share event objects (N2); replay checks record types only (N3); README links to files the package omits, and the demo ran on Node 22 (N4).

## Suggested fixes

- **F1:** refuse a home this process already holds, identified by device and inode, before touching `journal.db`. Add a competing-writer test that uses a second process.
- **F5:** use `held` only while the status is running or waiting.
- **F8:** roll back only while `db.isTransaction` is true.
- **Review tooling:** widen the PROC-3 pattern in `review/config.json`; it misses `any[]` and `(input: any)`.

## Notes on the review

- Hard-check flags (`writer`, `publish`, `owner`): ordinary words or OFS field names. DATA-2 holds.
- `config.json` lists a `refute` block for core risk. The brief did not, so it was not run.

## Behaviour: reducer states

```mermaid
stateDiagram-v2
    [*] --> workspace: start with repositories
    [*] --> routing: start without repositories
    workspace --> routing: prepared
    routing --> work: edge taken
    routing --> completed: edge to end
    routing --> failed: no edge holds or visit limit
    work --> check: stage names a check
    work --> gates: no check
    check --> gates: ok
    check --> failed: veto
    gates --> waiting: gate opens
    waiting --> gates: declared word from human
    gates --> routing: no gate left
```

Any unfinished state can be cancelled. A rejected or timed-out call fails the task. `routing` is the reducer's `edge` phase.

## Behaviour: commit and dispatch order

```mermaid
sequenceDiagram
    participant C as Client
    participant H as Host
    participant R as Reducer
    participant J as Journal
    participant F as Trusted function
    C->>H: send(command)
    H->>R: plan, state, input
    R-->>H: state, records, request
    H->>J: one transaction with records and command key
    H-->>C: events to watchers, then snapshot
    H->>F: next event loop turn, call with effect ID
    F-->>H: result
    H->>R: plan, state, result
    H->>J: commit result before the next dispatch
```
