# Demo transcript

A real run of `examples/launch.mjs` against `examples/snippet`, on Node 24.18.1, offline.
The launcher wires three trusted functions: a passthrough `turn` that needs no sign-in and mends
one mistake it knows, a step `parses` after the author that compiles the text with V8
(`new vm.Script`, compile only) and says `passed` or `failed`, and a `workspace` that makes one
directory per task. `ofs` is `src/cli/main.mjs` run bare. The home path is shortened to
`/home/demo/.ofs`; every other character is as printed.

The run shows, in order: a syntax error the step finds, sent back to the same stage by the line
it says, and the corrected source reaching its gate, the task read from a second process while
the first is gone, an undeclared word refused, a revision sent back with a note, a stale gate
refused, the final answer, the finished task read from a process with other bindings, the home
feed, and an argument the client rejects.

```text
$ examples/launch.mjs start examples/snippet 'function double(n { return n * 2 }' --by user:dana
   1 started       request="function double(n { return n * 2 }" by="user:dana"
   2 requested     stage="start" visit=0 kind="workspace"
   3 prepared      stage="start" visit=0 kind="workspace" dir="/home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b"
   4 routed        visit=0 to="propose"
   5 entered       stage="propose" visit=1 worker="author"
   6 requested     stage="propose" visit=1 kind="work" worker="author"
   7 returned      stage="propose" visit=1 kind="work" text="function double(n { return n * 2 }"
   8 requested     stage="propose" visit=1 kind="after"
   9 returned      stage="propose" visit=1 kind="after" text="failed\nSyntaxError: Unexpected token '{'"
  10 routed        visit=1 to="propose" says="failed"
  11 entered       stage="propose" visit=2 worker="author"
  12 requested     stage="propose" visit=2 kind="work" worker="author"
  13 returned      stage="propose" visit=2 kind="work" text="function double(n) { return n * 2 }"
  14 requested     stage="propose" visit=2 kind="after"
  15 returned      stage="propose" visit=2 kind="after" text="passed"
  16 routed        visit=2 to="review" says="passed"
  17 entered       stage="review" visit=3 worker="lead"
  18 requested     stage="review" visit=3 kind="work" worker="lead"
  19 returned      stage="review" visit=3 kind="work" text="function double(n) { return n * 2 }"
  20 gate.opened   stage="review" visit=3 name="decision" prompt="Keep this source?" outputs="keep | revise"
task cffc72ae-f5da-453f-9c91-1af4f2d8897b is waiting at review
workspace /home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b
gate decision: Keep this source?
answer with one of: keep | revise
  ofs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b WORD --gate cffc72ae-f5da-453f-9c91-1af4f2d8897b.v3.g0
[exit 0]

$ ofs read cffc72ae-f5da-453f-9c91-1af4f2d8897b        # another process, no functions wired
task cffc72ae-f5da-453f-9c91-1af4f2d8897b is waiting at review
workspace /home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b
gate decision: Keep this source?
answer with one of: keep | revise
  ofs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b WORD --gate cffc72ae-f5da-453f-9c91-1af4f2d8897b.v3.g0
held, unbound: turn is pinned at version passthrough-2, this host binds observer
next: Open the home with the pinned version to continue the task, or cancel it.
[exit 0]

$ examples/launch.mjs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b publish
answer: gate decision does not declare that word
next: Answer with exactly one of: keep, revise.
[exit 1]

$ examples/launch.mjs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b revise --note 'const double = (n) => n * 2;' --by user:owner
  21 gate.answered stage="review" visit=3 name="decision" text="revise" note="const double = (n) => n * 2;" by="user:owner"
  22 requested     stage="review" visit=3 kind="judge" worker="lead"
  23 returned      stage="review" visit=3 kind="judge" yes=true
  24 routed        visit=3 to="propose"
  25 entered       stage="propose" visit=4 worker="author"
  26 requested     stage="propose" visit=4 kind="work" worker="author"
  27 returned      stage="propose" visit=4 kind="work" text="const double = (n) => n * 2;"
  28 requested     stage="propose" visit=4 kind="after"
  29 returned      stage="propose" visit=4 kind="after" text="passed"
  30 routed        visit=4 to="review" says="passed"
  31 entered       stage="review" visit=5 worker="lead"
  32 requested     stage="review" visit=5 kind="work" worker="lead"
  33 returned      stage="review" visit=5 kind="work" text="const double = (n) => n * 2;"
  34 gate.opened   stage="review" visit=5 name="decision" prompt="Keep this source?" outputs="keep | revise"
task cffc72ae-f5da-453f-9c91-1af4f2d8897b is waiting at review
workspace /home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b
gate decision: Keep this source?
answer with one of: keep | revise
  ofs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b WORD --gate cffc72ae-f5da-453f-9c91-1af4f2d8897b.v5.g0
[exit 0]

$ examples/launch.mjs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b keep --gate cffc72ae-f5da-453f-9c91-1af4f2d8897b.v3.g0 --by user:owner   # the gate of the earlier visit
conflict: gate cffc72ae-f5da-453f-9c91-1af4f2d8897b.v3.g0 is not open
next: Read the task and answer the gate it shows now.
[exit 1]

$ examples/launch.mjs answer cffc72ae-f5da-453f-9c91-1af4f2d8897b keep --gate cffc72ae-f5da-453f-9c91-1af4f2d8897b.v5.g0 --by user:owner
  35 gate.answered stage="review" visit=5 name="decision" text="keep" by="user:owner"
  36 requested     stage="review" visit=5 kind="judge" worker="lead"
  37 returned      stage="review" visit=5 kind="judge" yes=false
  38 requested     stage="review" visit=5 kind="judge" worker="lead"
  39 returned      stage="review" visit=5 kind="judge" yes=true
  40 routed        visit=5 to="end"
  41 completed     output="const double = (n) => n * 2;"
task cffc72ae-f5da-453f-9c91-1af4f2d8897b is completed at review
workspace /home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b
output: const double = (n) => n * 2;
launcher: removed workspace /home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b
[exit 0]

$ ofs read cffc72ae-f5da-453f-9c91-1af4f2d8897b --json        # a finished task reads the same under any binding
{"id":"cffc72ae-f5da-453f-9c91-1af4f2d8897b","status":"completed","seq":41,"stage":"review","dir":"/home/demo/.ofs/work/cffc72ae-f5da-453f-9c91-1af4f2d8897b","output":"const double = (n) => n * 2;"}
[exit 0]

$ ofs feed --after 36
  37 cffc72ae-f5da-453f-9c91-1af4f2d8897b returned      stage="review" visit=5 kind="judge" yes=false
  38 cffc72ae-f5da-453f-9c91-1af4f2d8897b requested     stage="review" visit=5 kind="judge" worker="lead"
  39 cffc72ae-f5da-453f-9c91-1af4f2d8897b returned      stage="review" visit=5 kind="judge" yes=true
  40 cffc72ae-f5da-453f-9c91-1af4f2d8897b routed        visit=5 to="end"
  41 cffc72ae-f5da-453f-9c91-1af4f2d8897b completed     output="const double = (n) => n * 2;"
[exit 0]

$ ofs read cffc72ae-f5da-453f-9c91-1af4f2d8897b --bogus
invalid: Unknown option '--bogus'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- "--bogus"
next: usage: ofs [--home DIR] [--json] COMMAND
  start FACTORY_DIR REQUEST [--key K] [--by WHO]   start a task and follow it to its next pause
    [--from TASK] [--stage NAME]                   continue an ended task, enter at a stage
  read TASK                                        show the current snapshot
  watch TASK [--after SEQ]                         show the record, then follow to the next pause
  answer TASK [WORD] [--gate ID] [--note TEXT] [--key K] [--by WHO]
  cancel TASK [--key K] [--by WHO]
  pause TASK [--key K] [--by WHO]                  stop its call and hold it, also over a restart
  resume TASK [--key K] [--by WHO]                 let it go on and follow it to its next pause
  feed [--after POS] [--follow]                    events of every task in the home
The home is --home, else $OFS_HOME, else ~/.ofs. One process at a time writes a home.
[exit 1]
```
