# Follow-up review 3: OFS executor

## Verification of earlier findings

| ID | Was | Now |
|---|---|---|
| F15 crash during a commit left the home unopenable (DUR-2) | P0 | **fixed** |
| F16 relative, `%`, `\` paths opened once (DUR-2) | P0 | **fixed** |
| F17 second host told `unsupported` | P1 | **fixed**: `conflict` 1,500 of 1,500 |
| F18 two false README claims (PROC-6) | P1 | **fixed** |
| F10, F11 refused homes written, and claimed untouched | P0 | **fixed differently**: you changed DUR-5 and retired the reproduction |
| F12 relative `--home` in the launcher | P1 | **fixed** |

## 1. Outcome: approve

**Every finding from the last round is fixed, and a home reopened after each crash I tried.** What remains is P2.

## 2. What changed and why

The `immutable` pre-check broke good homes (F15 to F17). It is gone. Every open now takes SQLite's lock, then reads the format. A new `requireWritable` refuses unwritable homes at open. Under your new DUR-5, SQLite may recover a dead writer's journal before a foreign format is refused.

## 3. Approach

Key functions: `Journal` constructor, `requireWritable`, `asFault`.

```mermaid
sequenceDiagram
  participant H as Host
  participant F as Home
  participant S as SQLite
  H->>F: requireWritable: create home, check write access
  F-->>H: denied: invalid
  H->>S: open journal.db, BEGIN EXCLUSIVE
  S-->>H: busy: conflict
  S->>F: recover a dead writer's journal
  H->>S: read format and tables
  alt new file
    H->>S: create tables, record format 1
  else another format
    H->>S: close: unsupported
  end
  H->>S: COMMIT, journal_mode = DELETE
```

**The design (fourth attempt at this area) holds.** It is the simplest of the four: one connection, one path, no second reader and no hand-built URL. It held for: live holder (same module, worker thread, other process), crash mid-commit and on the first commit, write-ahead journal with a dead writer, unwritable home, unusual path names, and foreign homes closed cleanly. Two limits remain: simultaneous opens of a crashed home (F19), and, as in round 2, a holder process that reads `journal.db` with `fs` drops its own lock (the product never does).

## 4. Tests

| Run (on a copy) | Result |
|---|---|
| Executor tests | 144/144 pass; `host-faults` 8 more times, all pass |
| Contract, boundary | pass; engine 309, total 1,963 lines |
| Last round's four reproductions | all pass |
| All older reproductions | pass, except the two you retired |
| Probes in `verify/` | open cases, lock races, crashed-home races |

## 5. Findings

| ID | Sev. | Finding | Trigger |
|---|---|---|---|
| F19 | P2 | All openers of a crashed home can get `conflict` | Several hosts open it at the same instant; the next open succeeds |
| F20 | P2, unchanged code | A home named `file:...` cannot be opened | A relative `--home` starting with `file:` |
| F21 | P2 | No test for a format 1 journal that died in write-ahead mode | Another tool switches the mode and dies |

**F19 is the one to read.** With four openers released together, all lose in 25 to 33 of 40 rounds; earlier versions lost 0 to 4. With ordinary start-up it is 2 to 3 of 40. My likely explanation, untested: the older code did a little work before locking, which spread the openers out. I ranked it P2 because one writer still holds, nothing is lost and a retry works. If an operator's tooling starts hosts together and does not retry, treat it as P1.

**Gate.** No violation. PROC-5: the byte-for-byte assertions for dead-writer foreign homes are now weaker, which follows your DUR-5 change. The fixture-noun flags are ordinary domain words.

## 6. Question for you

**Q1.** `packet/API.md` still says a foreign format is refused "before it writes anything". DUR-5 now excepts SQLite's recovery. Should API.md and DECISIONS.md 5 say so too? Only a later format can trigger the difference.
