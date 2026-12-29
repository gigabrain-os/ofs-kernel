#!/bin/sh
# Test gaps: break one specified behaviour in a temporary copy and run the tests and the contract.
# Run from the repository root. The executor itself is left as it is.
ROOT="$PWD"
mutate() {
  C="$(mktemp -d "${TMPDIR:-/tmp}/mut.XXXXXX")/executor"
  mkdir "$C"
  cp -R executor/src executor/schemas executor/test executor/package.json executor/README.md "$C/"
  ln -s "$ROOT/executor/node_modules" "$C/node_modules"
  ln -s "$ROOT/packet" "$C/../packet"
  node -e 'const fs=require("fs");const [f,a,b]=process.argv.slice(1);const s=fs.readFileSync(f,"utf8");
    if(!s.includes(a))throw new Error("no match "+a);fs.writeFileSync(f,s.replace(a,()=>b))' "$C/$2" "$3" "$4" || return
  echo "== $1"
  (cd "$C" && node --no-warnings --test "test/*.test.mjs" 2>&1 | grep -E '^. (pass|fail) '
   node --no-warnings "$ROOT/packet/tests/contract.mjs" . >/dev/null 2>&1
   echo "contract exit $?")
}
mutate "child stages share a session per worker" src/engine/reduce.mjs \
  'return `${task}/${inline ? SCOPE : stage}`;' 'return `${task}/${inline ? SCOPE : stageOf(plan, stage).worker}`;'
mutate "a relative workspace dir is accepted" src/host/calls.mjs '&& isAbsolute(result.dir)' '&& isAbsolute("/")'
