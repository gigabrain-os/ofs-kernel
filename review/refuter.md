# Refuter instructions

A reviewer examined a change to the OFS executor in `executor/` and wrote `findings.json` in the run directory named in the brief above. Your job is to test each violation and each P0 or P1 finding and try to show it is wrong.

The design packet in `packet/` is the source of truth, with `review/principles.md` as its index. Treat `executor/` and `packet/` as read-only. Write only into the run directory.

For each finding:

1. Read the packet clause it cites. Check that the clause says what the finding claims.
2. Read the code it cites. Check that the code does what the finding claims.
3. Run its reproduction if it has one. Check that the failure comes from the claimed cause and that the test itself matches the packet.
4. Check its trigger. A finding marked `reachable` whose reproduction first builds a state this version of the code cannot produce is `hypothetical`: mark it `weakened` to P2, or to a `question` when it is a register violation.

Give each finding one status:

- `upheld`: the clause, the code and the reproduction all support it.
- `refuted`: state the specific error in the finding, with the clause or line that shows it.
- `weakened`: the finding is real at a lower severity. State the severity it deserves.

Write `refutation.json` in the run directory: an array of `{id, status, severity, reason}`.

Then apply the outcome rules from `review/reviewer.md` to the findings that survive and write `verdict.json` again with `{outcome, reason, refuted}`, where `refuted` lists the IDs you removed.

End your reply with the final outcome and its reason in one sentence.
