#!/bin/sh
# Starts the blind implementer for the executor in auto mode.
# Its sandbox settings live in executor/.claude/settings.json.
set -eu
cd "$(dirname "$0")/executor"
exec claude --strict-mcp-config --add-dir ../packet --permission-mode auto "$(cat <<'PROMPT'
Read ../packet/START.md and follow it. The packet in ../packet is read-only. Build in the current directory.

The network is unavailable, so work offline. Every allowed dependency and dev tool is already installed. Run `npm run check` often: it runs the formatter check, the strict type check (JSDoc types on .mjs), the linter, the unused-code check and both packet tests. Put your own tests in test/ and declare the terminal client under `bin` in package.json, so the unused-code check sees them as entry points. `npm run format` applies the formatter. Keep the tool configs as they are.

Declare data shapes once in types/*.d.ts as top-level `type` declarations. They are global, sit outside src and count toward no ceiling. In src, annotate with one-line JSDoc that names those types, such as `/** @param {Plan} plan */`. `npm run check` rejects @typedef, @callback, @property and @template in src. Comment only what the code cannot say.

The size ceilings are a design signal. Write clear, normally formatted code first. If you end up over a ceiling, leave the code readable, let the boundary test fail on size, and report which behaviour costs how many lines.
PROMPT
)"
