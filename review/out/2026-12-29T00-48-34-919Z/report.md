# Follow-up review 2: OFS executor

## Verification of last round

| ID | Was | Now |
|---|---|---|
| F10 refused homes were written (DUR-5) | P0 | **fixed**: files and bytes unchanged in every refused case |
| F11 false "unchanged" claim (PROC-6) | P0 | **fixed**: that claim holds; other new claims fail (F18) |
| F12 relative `--home` failed the task | P1 | **fixed**: a second command on that home now fails (F16) |
| F13 tabs and CR printed as codes | P2 | **fixed** |
| F14 permission errors said `unsupported` | P2 | **fixed** for create and read |
| U1 `./cli` export (ARCH-2) | unsure | **fixed differently**: the register records the owner's decision |

The reproductions for F1 to F4 from the first review still pass.

## 1. Outcome: reject

**A home can now be impossible to reopen: after a crash during a commit, or when its path is relative or holds `%` or `\` (DUR-2).** The previous code reopened all of these.

## 2. What changed and why

To stop refused homes being written (F10), the format check became an `immutable` SQLite open. Also: the launcher resolves `--home`, output keeps tabs and newlines, and permission errors are `invalid`.

## 3. Approach

```mermaid
flowchart TD
  A[open home] --> B{journal.db exists?}
  B -- no --> L[locked open for writing]
  B -- yes --> W{journal.db-wal exists?}
  W -- yes --> U[unsupported]
  W -- no --> P["immutable read: no lock, rollback journal ignored<br/>refuseOtherFormat, URL built from the path"]
  P -- "path mangled (F16)" --> I[invalid]
  P -- "half-written file: crash (F15) or live holder (F17)" --> U
  P -- other format --> U
  P -- format 1 or empty --> L
  L -- held --> C[conflict]
  L --> R[roll back, check format, journal_mode = DELETE]
```

**The format check (third attempt).** It now holds for what it was built to do: refused homes stay untouched. The area as a whole does **not** hold. An immutable open is meant for a file nobody changes, and this one is read while it may be half written. Every home passes through it, so its mistakes reach good homes. The single-writer lock itself still holds (same module, worker thread, other process, 40 races).

**Suggested direction (untried).**
- When the immutable read cannot parse the file and `journal.db-journal` exists, go on to the locked open. It answers `conflict` for a held home and recovers a crashed one.
- That path would also roll back a cut-off home of another format. Keeping DUR-5 there means reading the version from the rollback journal's saved first page, or the owner narrowing DUR-5 for cut-off homes.
- F16 is separate and small: `resolve()` the path and encode `%` and `\`. Tried on a copy; the reproduction passes.

## 4. Tests

| Run | Result |
|---|---|
| Executor tests, on a copy (`test-output.txt`) | 139/139 pass |
| `packet/tests/contract.mjs` | pass |
| `packet/tests/boundary.mjs` | pass: engine 309, total 1,988 lines |
| Removed or weakened assertions (diff of `test/`) | none |
| `repro/crash-mid-commit` | **fails**; previous snapshot passes |
| `repro/reopen-home-path` | **fails 3/3**; previous snapshot passes |
| `repro/busy-home-conflict` | **fails** (timing-based: 109 of 300 wrong) |
| `repro/unwritable-journal` | **fails** |

Run any of them with `node --no-warnings --test review/out/2026-12-29T00-48-34-919Z/repro/<name>.test.mjs`. The crash test uses `ulimit -f` to kill its own child process inside a commit.

The new tests miss these because no test kills a writer inside a commit, and the relative-home test runs one command.

## 5. Findings

| ID | Severity | Finding | Where |
|---|---|---|---|
| F15 | **P0**, DUR-2 | A commit cut off by a crash leaves the home `unsupported` for good | `journal.mjs:152` |
| F16 | **P0**, DUR-2 | Relative, `%` and `\` home paths open once only | `journal.mjs:146` |
| F18 | P1, PROC-6 | README: unwritable journal is not `invalid`; cut-off commits are not rolled back | `README.md:127-129` |
| F17 | P1 | Second host is told `unsupported` while the holder commits | `journal.mjs:157` |

**Gate.** The other register entries touched by this change show no violation. The fixture-noun flags (`writer`, `publish`, `owner`) are ordinary domain words.
