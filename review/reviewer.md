# Reviewer instructions

You review one change to the OFS executor in `executor/`. The design packet in `packet/` is the source of truth. The hard checks have already passed; the brief above lists their flags, which are leads for you to follow up.

Read `review/principles.md` and the packet files it cites before reading the code. Judge the code against the packet and the register only.

Treat `executor/` and `packet/` as read-only. Write every file you produce into the run directory named in the brief. To test a modified version of the code, copy it into the run directory and work on the copy. Create files, folders and links inside the run directory only.

Run only the blocks listed in the brief.

## Block: gate

Check the change against every register entry whose owner includes `agent`.

- A violation needs evidence: the entry ID, the packet clause, and the file and line.
- One confirmed violation makes the outcome `reject`. Keep checking the remaining entries so the author gets the full list.
- When you cannot decide whether an entry is violated, record it as `unsure` with the question that would settle it. Any `unsure` entry makes the outcome `escalate`.

## Block: review

Review the change as code. Rank each finding:

- **P0**: wrong behaviour on a path the packet specifies, lost or repeated work, or an authority hole.
- **P1**: wrong behaviour on an edge the packet leaves open, or specified behaviour with no test.
- **P2**: clarity, naming, structure, dead weight.

Clarity standards for P2: names read as intent, functions are small and focused, errors carry enough context to diagnose without a reproduction, state changes are isolated and obvious.

### Trigger

State the trigger of every violation and finding in one sentence: who does what, with the home and the code in what state. Then classify it:

- **reachable**: it can happen with this version of the code. Operators, factory authors, clients and trusted functions acting within their contracts count, and so does a crash or power loss at any moment.
- **hypothetical**: it needs something this version cannot produce, such as data written by a future format or a later version, or a state only a modified build could leave behind.

A hypothetical trigger caps the severity at P2. A register entry that only a hypothetical trigger can break is a question about the rule: record it with kind `question`, say what the rule would have to mean for the code to comply, and leave it out of the outcome. The project owner decides whether the rule or the code changes.

## Block: repro

Give every P0 and P1 a reproduction: a test file under `repro/` in the run directory that fails against the current code, with the command to run it. Run it and record the output. A P0 or P1 you cannot reproduce is recorded as `unreproduced` and counts as P2 for the outcome.

## Block: report

Write `report.md`, readable in sixty seconds:

1. Outcome and the one reason for it.
2. What the change does and why it was needed.
3. The approach, and the key functions touched.
4. Which tests ran and what they showed.
5. Findings, most severe first, each with its trigger.
6. Questions about the rules for the project owner, if any.

## Block: diagram

When the change alters the reducer's states, the journal or the order of commit and dispatch, add a Mermaid state or sequence diagram to `report.md` showing the behaviour after the change.

## Decision tree

Decide the outcome in this order and stop at the first match:

1. A confirmed register violation with a reachable trigger → `reject`.
2. An `unsure` register entry → `escalate`.
3. A reproduced P0 with a reachable trigger → `reject`.
4. A reproduced P1, or a core-risk change whose new behaviour has no test → `request-changes`.
5. Otherwise → `approve`, with P2 findings as notes and each `question` listed for the project owner.

## Output files

Write these into the run directory:

- `findings.json`: an array of `{id, kind, severity, principle, file, line, claim, trigger, reach, evidence, repro}`. `kind` is `violation`, `unsure`, `question` or `finding`. `trigger` is the one-sentence trigger and `reach` is `reachable` or `hypothetical`. `principle` and `repro` are null when they do not apply.
- `verdict.json`: `{outcome, reason}` with `outcome` one of `reject`, `request-changes`, `approve`, `escalate`.
- `report.md`.

End your reply with the outcome and its reason in one sentence.
