# Follow-up review: OFS executor

## Verification of last round

| ID | Was | Now | How checked |
|---|---|---|---|
| F1 | P0, DUR-3: thread drops the writer lock | **fixed** | repro passes; overwrite script's second writer refused |
| F2 | P0, DATA-4: alias key drops a check or gate | **fixed** | repro passes |
| F3 | P1, DATA-4: shared worker `invalid` | **fixed** | repro passes |
| F4 | P1: unprintable rejection stops the host | **fixed** | repro passes |
| F5–F9 | P2 | **fixed** (F6 and F9 have side effects: F13, F12) | new tests; judge mutation now caught |
| U1 | unsure, ARCH-2 (`./cli` export) | **open**, unchanged code; for the owner | |

## 1. Outcome: reject

**A home of another format is now written before it is refused (DUR-5).** The previous code wrote nothing.

## 2. What changed and why

Fixes for last round's findings: the writer lock, duplicate keys, shared workers, unprintable rejections, and five CLI, launcher and test notes.

## 3. Approach

- Lock: `Journal` leaves `journal.db` to SQLite alone. A read-only probe (`refuseOtherFormat`) runs first, then a locked read-write open.
- Input: `uniqueKeys` resolves aliases; `localWorker` refuses `warp/` references.
- CLI and calls: `sendToOne`, `answeredGates`, `plain`, `describeError`, `printed`.

```mermaid
sequenceDiagram
  participant H as Host
  participant P as Read-only probe
  participant J as journal.db
  participant W as Locked connection
  opt journal.db exists
    H->>P: check mode and format
    P->>J: read (can create -wal and -shm)
    alt other format or write-ahead mode
      P-->>H: unsupported
    else another host holds it
      P-->>H: conflict
    else transaction cut off
      P-->>H: read-only error, continue
    end
  end
  H->>W: open and BEGIN EXCLUSIVE
  W->>J: roll back a cut-off transaction
  alt other format
    W-->>H: unsupported (after the rollback wrote)
  else format 1 or empty
    W-->>H: lock held until close
  end
```

**The lock design (third attempt).** One writer now holds in every supported case tried: same module, second package copy, worker thread as intruder or holder, other process, symlinked home, crash, and 40 races of four opens (one winner each). One limit remains, inherent to locks on this file: if the holder's own process reads `journal.db` with `fs`, the lock drops and another process gets in. The area does **not** yet hold for refusal: a read-only SQLite connection still creates sidecar files.

**Suggested direction (untried).** Read the header bytes, as before, only when no host can be holding the file. A separate lock file allows that: check the header before creating the lock when it is absent, and again once it is held.

## 4. Tests

- Suite: 130 pass, 0 fail (`test-output.txt`). Contract passes. Boundary passes: engine 309, total 1,971 of 3,000.
- Last round's four repro files: all pass (`verify/`).
- New repros in `repro/` fail on the current code. The DUR-5 one passes 3 of 3 on the previous snapshot.

## 5. Findings

| ID | Sev | What | Where | Repro (`repro/`) |
|---|---|---|---|---|
| F10 | P0, **DUR-5** | Cut-off format 2 journal is rolled back, and write-ahead homes gain files, before refusal | `src/host/journal.mjs:141,150` | `refused-home-untouched.test.mjs` |
| F11 | P0, **PROC-6** | README and module comment claim refused homes are left unchanged | `README.md:124` | same |
| F12 | P1 | Relative `--home` fails the task permanently in the example launcher | `examples/launch.mjs:14` | `relative-home.test.mjs` |
| F13 | P2 | Tabs and CRs in output print as `\x09`, `\x0d` | `src/cli/main.mjs:231` | |
| F14 | P2 | Permission failures reported as `unsupported` | `src/host/journal.mjs:196` | |

**Gate.** The other register entries show no violation. The fixture-noun flags are ordinary domain words.
