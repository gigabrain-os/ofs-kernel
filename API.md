# API 1 · JavaScript contract

Export only async open({home,turn,checks,workspace?,limits?,human}) from src/host/index.mjs. limits is {stall?,wall?} in milliseconds: stall defaults to 600000, wall to none. It returns {send,read,watch,close}. Return a plain object with these enumerable methods. Opening and closing manage lifetime. One home owns the journal. close() releases the writer, pending watchers and handles. IDs are nonempty strings. All data is JSON except functions, the human capability and AbortSignal.

## Three operations

- await send(command, authority?) returns a snapshot immediately after committing the command. Run work asynchronously. Every command has a client-assigned key unique within the home. Unknown kinds fail with invalid. An exact duplicate returns the current snapshot without another effect. Fail on different content with the same key. Never persist the authority. Check authority before deduplication.
- await read(id) returns the current snapshot.
- watch(id, after=0) is an async iterable of committed events with seq > after, in order, then live. Gapless replay-to-live handoff. No periodic reads. Close after terminal event or iterator return. A reconnect resumes from the last seen seq. Between committed events it also yields progress items {id,type:'progress',data}. They have no seq, are never persisted or replayed and never change state. data holds the effect, stage and visit of the running call plus what the function reported. A watcher receives every progress item reported after its first item was delivered. With no watcher they are dropped.

Commands (kind plus fields)
    start   key dir request
    answer  key id gate text
    cancel  key id

answer and cancel require the exact object passed as human by the trusted launcher. Use a fresh object at each open. Never accept an actor flag as authority. In the demo only the operator terminal holds it. No listening server. The adapter functions receive no API object. The caller running host code is trusted.

Snapshot {id, status, seq, stage?, dir?, gate?, output?, error?}. dir is the workspace directory once prepared. Status running, waiting, completed, failed or cancelled. Waiting includes gate {id,name,prompt,outputs}. Answer uses the gate ID. Completed includes output. Failed includes error. Invalid commands reject with an Error carrying code, message, next and optional path. Codes invalid, unsupported, unbound, forbidden, conflict, missing, answer, limit, timeout, uncertain, check, worker. Refusals leave task state unchanged. CLI --json uses the same fields, including on stderr.

Events {id,seq,type,data} use task ID and contiguous per-task sequence from 1. First started, last completed, cancelled or failed. Include prepared, entered, requested, returned, gate.opened, gate.answered and routed where applicable. prepared records the directory. Record stage, visit, effect ID, decisions, actor, reason, stable binding ID, timestamps, elapsed time and available token usage. Distinguish unknown from zero. Include enough to reproduce transitions without a model. Keep private reasoning, credentials and redundant prompt copies out. Public records may omit internal state. Measure the UTF-8 size of model input.

## Three trusted host callbacks

    turn(input, signal, report) -> Promise<{text:string, usage?:{input:number,output:number}} | {yes:boolean}>
    checks[name](input, signal, report) -> Promise<{ok:boolean, reason?:string}>
    workspace(input, signal, report) -> Promise<{dir:string}>

Each function has a stable .version string. Pin versions, refuse a changed binding before dispatch. report(data) takes a JSON object, returns nothing and may be called any number of times while the call is open. Each report restarts the stall clock and reaches live watchers as a progress item. A report after the call settled or was aborted is ignored. A call with no report for limits.stall fails with timeout. So does a call that exceeds limits.wall.

workspace is called once per task, before the first stage, when the factory declares at least one repository. Its input is effect, task, request and repositories (the declared entries, as data). It returns an absolute path. The host records it and passes it as dir to every turn and check of that task, also after a restart, without calling workspace again. A factory with repositories and no workspace function fails with unbound. Without repositories workspace is not called and dir is null. The host never touches the directory and never removes it.

For turn and check, input always contains effect, task, stage, visit, request and dir. For check add text. The previous result survives unconditional edges, including a return for rework. For turn add kind (work or judge), worker, model, session, system, prompt, previous (string or null), answers (gate name to text for current context). Include declared inputs and outputs if present. On work return text. On judge set prompt to the exact condition and return yes. Judge runs as the scope worker with the just-finished output as previous, or null at start. A stage whose worker differs from the scope's has one child session for the task: every visit to it gets the same session name, and no other stage shares it. Session names persist across restarts. The adapter maintains logical history by session and effect ID. After a restart the host calls a pending function again with the same effect ID and input. The adapter resumes that work, returns its stored result or rejects with code uncertain. Use a trusted local adapter for the demo that requires no sign-in. Do not build a model SDK.

Run from the implementation root
    node /path/to/packet/tests/contract.mjs .
    node /path/to/packet/tests/boundary.mjs .

Also supply crash tests at every commit and dispatch boundary, duplicate and conflicting keys, competing writer, cancellation during a turn, stale answer, stall timeout, a stall clock restarted by progress, wall limit, a restart during a call that then resumes by effect ID, repositories without a workspace function, a workspace kept across a restart, changed binding, replay equivalence and 33rd visit. Scripted tests are a floor. Hand-test the terminal path and document what still requires an operator.
