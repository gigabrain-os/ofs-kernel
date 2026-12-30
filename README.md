# OFS reference executor: clean-room build and review

A blind agent builds the executor in `executor/` from the design packet in `packet/`. A review pipeline in `review/` checks every change against the packet.

| Path | What it is |
|---|---|
| `packet/` | The design packet, exported from `gigabrain-os/ofs-kernel` at the commit in `packet.commit`. The source of truth. |
| `executor/` | The executor. The builder agent works here and sees only this folder and `packet/`. |
| `launch-executor.sh` | Starts a builder session: sandboxed, offline, auto mode. |
| `review/principles.md` | The register of principles every change is held to. |
| `review/reviewer.md`, `followup.md`, `refuter.md` | Instructions for the reviewing agents: severity ranks, triggers, decision tree. |
| `review/config.json` | Review blocks by risk level, reviewer model and effort, retired reproductions. |
| `review/run.mjs` | The review pipeline. |
| `review/out/` | One folder per review run: findings, report, verdict, reproductions. |
| `review/snapshots/` | The executor as each review saw it, so a follow-up round can diff against it. |

## Setting up on a new machine

Requires Node 24 and Claude Code.

```sh
cd executor
npm ci --no-offline        # .npmrc keeps npm offline for the builder; this one install needs the network
npm run check && npm test
cd ..
node review/run.mjs check  # hard checks, including every earlier reproduction
```

`executor/.claude/settings.json` holds the builder's sandbox. Its three `Read(~/__underworld/...)` deny rules name folders on the first machine; replace them with the folders that hold other runtimes on yours.

## Working loop

1. **Builder.** Put instructions in `executor/review-feedback/README.md`, start a session in `executor/` and say: `Read review-feedback/README.md and do what it says.` For a new session:
   `claude --strict-mcp-config --add-dir ../packet --permission-mode auto "<prompt>"`
2. **Hard checks.** `node review/run.mjs check`
3. **Review.**
   - Fresh full review: `node review/run.mjs review`
   - Review of one change: `node review/run.mjs review --base <git ref>`
   - Same reviewer on what changed since its last round: `node review/run.mjs followup review/out/<run>`
4. **Feedback.** Copy `report.md`, `findings.json`, `refutation.json` and `repro/*.mjs` from the run into `executor/review-feedback/`, change `../../../../executor/` to `../../` in the test imports, and write the README for the builder.

A follow-up resumes the reviewer's Claude Code session, which lives on the machine that ran it. On another machine, start with a fresh `review`.

## Decisions on record

- The `./cli` package export is a launcher entry outside the three-operation host surface (ARCH-2).
- The README is enough documentation for the package (ARCH-5).
- A foreign-format home is refused before the host creates anything of its own in it. SQLite's housekeeping on open is outside the rule (DUR-5).
- A finding whose trigger this version of the code cannot produce is a question for the owner and stays out of the verdict.
- Size ceilings are a design signal. Going over is reported and decided by the owner (ARCH-4).

## Open items

- Exit rule: whether P1 findings keep blocking approval or go to a backlog once no reachable P0 remains.
- Deletion pass on the executor once a review approves. `src/host/journal.mjs` is the first place to look.
- One fresh full review before the core is frozen. Turn `refute` off in `review/config.json` after that.
- Held-out fault tests written from `packet/API.md`, a scan of builder session logs for sandbox workarounds, and a similarity scan against `ofs-runtime`.
- Delivery of review reports to GitHub pull requests.

## License

MIT, see [LICENSE](LICENSE). The specification and its schemas in `packet/upstream` have their own licenses beside them.
