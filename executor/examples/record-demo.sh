#!/bin/zsh -f
# Records docs/DEMO.md again with whichever `node` is first on PATH.
set -u
cd "${0:A:h}/.." || exit 1
WORK=${TMPDIR:-/tmp}/ofs-demo-$$
mkdir -p $WORK
export OFS_HOME=$WORK/home
OUT=$WORK/transcript.txt
: > $OUT
show() { echo "\$ $1" >> $OUT; shift; "$@" >> $OUT 2>&1 < /dev/null; echo "[exit $?]" >> $OUT; echo >> $OUT; }
launch() { node --no-warnings examples/launch.mjs "$@"; }
ofs() { node --no-warnings src/cli/main.mjs "$@"; }
show "examples/launch.mjs start examples/snippet 'function double(n { return n * 2 }'" launch start examples/snippet 'function double(n { return n * 2 }'
show "examples/launch.mjs start examples/snippet 'function double(n) { return n * 2 }' --by user:dana" launch start examples/snippet 'function double(n) { return n * 2 }' --by user:dana
ID=$(grep -o 'task [0-9a-f-]* is waiting' $OUT | head -1 | cut -d' ' -f2)
show "ofs read $ID        # another process, no functions wired" ofs read $ID
show "examples/launch.mjs answer $ID publish" launch answer $ID publish
show "examples/launch.mjs answer $ID revise --note 'const double = (n) => n * 2;' --by user:owner" launch answer $ID revise --note 'const double = (n) => n * 2;' --by user:owner
show "examples/launch.mjs answer $ID keep --gate $ID.v2.g0 --by user:owner   # the gate of the earlier visit" launch answer $ID keep --gate $ID.v2.g0 --by user:owner
show "examples/launch.mjs answer $ID keep --gate $ID.v4.g0 --by user:owner" launch answer $ID keep --gate $ID.v4.g0 --by user:owner
show "ofs read $ID --json        # a finished task reads the same under any binding" ofs read $ID --json
show "ofs feed --after 40" ofs feed --after 40
show "ofs read $ID --bogus" ofs read $ID --bogus
OUT=$OUT OFS_HOME=$OFS_HOME VERSION=$(node -p 'process.versions.node') python3 - <<'PY'
import os, re
out = open(os.environ["OUT"]).read().replace(os.environ["OFS_HOME"], "/home/demo/.ofs").rstrip("\n")
doc = open("docs/DEMO.md").read()
head = re.sub(r"on Node [\d.]+,", f"on Node {os.environ['VERSION']},", doc[: doc.index("```text")])
open("docs/DEMO.md", "w").write(head + "```text\n" + out + "\n```\n")
PY
echo "recorded docs/DEMO.md on Node $(node -p 'process.versions.node')"
