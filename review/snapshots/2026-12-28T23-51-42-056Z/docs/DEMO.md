# Demo transcript

A real run of `examples/launch.mjs` against `examples/snippet`, on Node 24.20.0, offline.
The launcher wires three trusted functions: a passthrough `turn` that needs no sign-in, a
`parses` check that compiles the text with V8 (`new vm.Script`, compile only), and a
`workspace` that makes one directory per task. `ofs` is `src/cli/main.mjs` run bare. The home
path is shortened to `/home/demo/.ofs`; every other character is as printed.

The run shows, in order: the check refusing a syntax error, a corrected request reaching its
gate, the task read from a second process while the first is gone, an undeclared word refused,
a revision sent back with a note, a stale gate refused, the final answer, the finished task
read from a process with other bindings, the home feed, and an argument the client rejects.

```text
$ examples/launch.mjs start examples/snippet 'function double(n { return n * 2 }'
   1 started       request="function double(n { return n * 2 }"
   2 requested     stage="start" visit=0 kind="workspace"
   3 prepared      stage="start" visit=0 kind="workspace" dir="/var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/80ec7aa1-87f5-4549-ba9a-b0bbeaa28f16"
   4 routed        visit=0 to="propose"
   5 entered       stage="propose" visit=1 worker="author"
   6 requested     stage="propose" visit=1 kind="work" worker="author"
   7 returned      stage="propose" visit=1 kind="work" text="function double(n { return n * 2 }"
   8 requested     stage="propose" visit=1 kind="check"
   9 returned      stage="propose" visit=1 kind="check" ok=false reason="SyntaxError: Unexpected token '{'"
  10 failed        stage="propose" visit=1 check: SyntaxError: Unexpected token '{'
task 80ec7aa1-87f5-4549-ba9a-b0bbeaa28f16 is failed at propose
workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/80ec7aa1-87f5-4549-ba9a-b0bbeaa28f16
check: SyntaxError: Unexpected token '{'
next: Start a new task with a request the check accepts.
launcher: removed workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/80ec7aa1-87f5-4549-ba9a-b0bbeaa28f16
[exit 0]

$ examples/launch.mjs start examples/snippet 'function double(n) { return n * 2 }' --by user:dana
   1 started       request="function double(n) { return n * 2 }" by="user:dana"
   2 requested     stage="start" visit=0 kind="workspace"
   3 prepared      stage="start" visit=0 kind="workspace" dir="/var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e"
   4 routed        visit=0 to="propose"
   5 entered       stage="propose" visit=1 worker="author"
   6 requested     stage="propose" visit=1 kind="work" worker="author"
   7 returned      stage="propose" visit=1 kind="work" text="function double(n) { return n * 2 }"
   8 requested     stage="propose" visit=1 kind="check"
   9 returned      stage="propose" visit=1 kind="check" ok=true
  10 routed        visit=1 to="review"
  11 entered       stage="review" visit=2 worker="lead"
  12 requested     stage="review" visit=2 kind="work" worker="lead"
  13 returned      stage="review" visit=2 kind="work" text="function double(n) { return n * 2 }"
  14 gate.opened   stage="review" visit=2 name="decision" prompt="Keep this source?" outputs="keep | revise"
task af437c49-d1c5-4180-ae47-7a8d4aa2169e is waiting at review
workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e
gate decision: Keep this source?
answer with one of: keep | revise
  ofs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e WORD --gate af437c49-d1c5-4180-ae47-7a8d4aa2169e.v2.g0
[exit 0]

$ ofs read af437c49-d1c5-4180-ae47-7a8d4aa2169e        # another process, no functions wired
task af437c49-d1c5-4180-ae47-7a8d4aa2169e is waiting at review
workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e
gate decision: Keep this source?
answer with one of: keep | revise
  ofs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e WORD --gate af437c49-d1c5-4180-ae47-7a8d4aa2169e.v2.g0
held, unbound: turn is pinned at version passthrough-1, this host binds observer
next: Open the home with the pinned version to continue the task, or cancel it.
[exit 0]

$ examples/launch.mjs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e publish
answer: gate decision does not declare that word
next: Answer with exactly one of: keep, revise.
[exit 1]

$ examples/launch.mjs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e revise --note 'const double = (n) => n * 2;' --by user:owner
  15 gate.answered stage="review" visit=2 name="decision" text="revise" note="const double = (n) => n * 2;" by="user:owner"
  16 requested     stage="review" visit=2 kind="judge" worker="lead"
  17 returned      stage="review" visit=2 kind="judge" yes=true
  18 routed        visit=2 to="propose"
  19 entered       stage="propose" visit=3 worker="author"
  20 requested     stage="propose" visit=3 kind="work" worker="author"
  21 returned      stage="propose" visit=3 kind="work" text="const double = (n) => n * 2;"
  22 requested     stage="propose" visit=3 kind="check"
  23 returned      stage="propose" visit=3 kind="check" ok=true
  24 routed        visit=3 to="review"
  25 entered       stage="review" visit=4 worker="lead"
  26 requested     stage="review" visit=4 kind="work" worker="lead"
  27 returned      stage="review" visit=4 kind="work" text="const double = (n) => n * 2;"
  28 gate.opened   stage="review" visit=4 name="decision" prompt="Keep this source?" outputs="keep | revise"
task af437c49-d1c5-4180-ae47-7a8d4aa2169e is waiting at review
workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e
gate decision: Keep this source?
answer with one of: keep | revise
  ofs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e WORD --gate af437c49-d1c5-4180-ae47-7a8d4aa2169e.v4.g0
[exit 0]

$ examples/launch.mjs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e keep --gate af437c49-d1c5-4180-ae47-7a8d4aa2169e.v2.g0 --by user:owner   # the gate of the earlier visit
conflict: gate af437c49-d1c5-4180-ae47-7a8d4aa2169e.v2.g0 is not open
next: Read the task and answer the gate it shows now.
[exit 1]

$ examples/launch.mjs answer af437c49-d1c5-4180-ae47-7a8d4aa2169e keep --gate af437c49-d1c5-4180-ae47-7a8d4aa2169e.v4.g0 --by user:owner
  29 gate.answered stage="review" visit=4 name="decision" text="keep" by="user:owner"
  30 requested     stage="review" visit=4 kind="judge" worker="lead"
  31 returned      stage="review" visit=4 kind="judge" yes=false
  32 requested     stage="review" visit=4 kind="judge" worker="lead"
  33 returned      stage="review" visit=4 kind="judge" yes=true
  34 routed        visit=4 to="end"
  35 completed     output="const double = (n) => n * 2;"
task af437c49-d1c5-4180-ae47-7a8d4aa2169e is completed at review
workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e
output: const double = (n) => n * 2;
launcher: removed workspace /var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e
[exit 0]

$ ofs read af437c49-d1c5-4180-ae47-7a8d4aa2169e --json        # a finished task reads the same under any binding
{"id":"af437c49-d1c5-4180-ae47-7a8d4aa2169e","status":"completed","seq":35,"stage":"review","dir":"/var/folders/_4/8p16r5ps67v8b6dgkj9tzvh40000gn/T/ofs-demo-36019/home/work/af437c49-d1c5-4180-ae47-7a8d4aa2169e","output":"const double = (n) => n * 2;"}
[exit 0]

$ ofs feed --after 40
  41 af437c49-d1c5-4180-ae47-7a8d4aa2169e returned      stage="review" visit=4 kind="judge" yes=false
  42 af437c49-d1c5-4180-ae47-7a8d4aa2169e requested     stage="review" visit=4 kind="judge" worker="lead"
  43 af437c49-d1c5-4180-ae47-7a8d4aa2169e returned      stage="review" visit=4 kind="judge" yes=true
  44 af437c49-d1c5-4180-ae47-7a8d4aa2169e routed        visit=4 to="end"
  45 af437c49-d1c5-4180-ae47-7a8d4aa2169e completed     output="const double = (n) => n * 2;"
[exit 0]

$ ofs read af437c49-d1c5-4180-ae47-7a8d4aa2169e --bogus
invalid: Unknown option '--bogus'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- "--bogus"
next: usage: ofs [--home DIR] [--json] COMMAND
  start FACTORY_DIR REQUEST [--key K] [--by WHO]   start a task and follow it to its next pause
  read TASK                                        show the current snapshot
  watch TASK [--after SEQ]                         show the record, then follow to the next pause
  answer TASK [WORD] [--gate ID] [--note TEXT] [--key K] [--by WHO]
  cancel TASK [--key K] [--by WHO]
  feed [--after POS] [--follow]                    events of every task in the home
The home is --home, else $OFS_HOME, else ~/.ofs. One process at a time writes a home.
[exit 1]
```
