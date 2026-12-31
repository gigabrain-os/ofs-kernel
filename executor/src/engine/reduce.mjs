const LAST_VISIT = 32;
const START = "start";
const END = "end";
// Where the root's worker judges in a chain begun before workers shared a session. OFS reserves
// this stage name, so no stage has a session under it.
const SCOPE = "foreman";
const WORD_SEPARATOR = " | ";
const LEFT_OUT = { stage: null, until: null, from: null, inherited: null, workspace: null };

export const FINAL = ["completed", "failed", "cancelled"];

/** @param {FaultCode} code @param {string} message @param {string} next @param {string} [path] @returns {Fault} */
export function fault(code, message, next, path) {
  const error = Object.assign(new Error(message), { code, next });
  return path === undefined ? error : Object.assign(error, { path });
}

/** @param {Plan} plan @param {TaskState | null} prior @param {EngineInput} input @returns {Step} */
export function reduce(plan, prior, input) {
  const run = input.type === "started" ? begin(plan, prior, input) : resume(plan, prior, input);
  return { state: run.state, records: run.records, request: request(plan, run.state) };
}

/** @param {Plan} plan @param {TaskState} state @returns {WorkRequest | null} */
export function request(plan, state) {
  if (state.effect === null || state.paused) return null;
  const context = { effect: state.effect, stage: placeOf(state), visit: state.visit };
  if (state.phase === "workspace") return { ...context, kind: "workspace" };
  // A judgment at the root's start has no finished output before it, also in a continued task.
  const prior = state.stage === null ? undefined : lastOf(state);
  const left = { previous: prior?.text ?? null, ...addedOf(prior), answers: prior?.answers ?? {} };
  const turn = { ...context, ...left };
  if (["before", "work", "after"].includes(state.phase)) return workRequest(plan, state, turn);
  const worker = leadOf(plan, scopeAt(plan, state));
  const session = sessionOf(plan, state);
  return { ...turn, kind: "judge", worker, session, prompt: conditionAt(plan, state) };
}

// The turn of a visit, or a step before or after it: the one after it gets the text of the turn.
/** @param {Plan} plan @param {TaskState} state @param {CallContext & Preceding} base @returns {WorkRequest} */
function workRequest(plan, state, base) {
  const stage = stageOf(plan, state.stage);
  const { phase: kind, text } = state;
  if (kind === "before" || kind === "after") {
    const name = stage[kind];
    if (name === undefined) throw broken(`no step ${kind} the worker at ${state.stage}`);
    return { ...base, kind, name, ...(text !== null && { text }) };
  }
  if (stage.prompt === undefined) throw broken(`no work to do at ${state.stage}`);
  /** @type {TurnRequest} */
  const turn = {
    ...base,
    kind: "work",
    worker: stage.worker,
    session: sessionOf(plan, state, stage),
    prompt: stage.prompt,
  };
  if (stage.inputs !== null) turn.inputs = stage.inputs;
  if (stage.outputs !== null) turn.outputs = stage.outputs;
  if (state.text !== null) turn.prepared = state.text;
  return turn;
}

/** @param {Plan} plan @param {TaskState} state @returns {string} */
function conditionAt(plan, state) {
  const condition =
    state.phase === "gate"
      ? stageOf(plan, state.stage).gates[state.index]?.when
      : edgesOf(plan, state)[state.index]?.when;
  if (typeof condition !== "string") throw broken(`no condition at ${state.phase} ${state.index}`);
  return condition;
}

// The session of a leaf at work, or of a judgment when none is given. It is named after the first
// task of the chain, so a task that continues another goes on in it. A worker has one, for all it
// does; no stage name holds a slash, so a leaf with a window or a folder of its own, and so with a
// session of its own, never meets it. A chain begun before workers shared one has a session for
// each scope and for each leaf of another worker.
/** @param {Plan} plan @param {TaskState} state @param {Stage} [leaf] @returns {string} */
function sessionOf(plan, state, leaf) {
  const scope = scopeAt(plan, state);
  const lead = leadOf(plan, scope);
  const worker = leaf?.worker ?? lead;
  const shared = state.contextWindow === "worker";
  const asked = leaf?.contextWindow === "own" || leaf?.folder === "own";
  const own = asked || (!shared && worker !== lead);
  const name = shared ? `worker/${worker}` : (scope ?? SCOPE);
  return `${state.chain}/${own ? state.stage : name}`;
}

/** @param {Plan} plan @param {string | undefined} scope @returns {string} The worker of a scope. */
const leadOf = (plan, scope) => (scope === undefined ? plan.worker : stageOf(plan, scope).worker);

/** @param {TaskState} state @returns {StageResult | undefined} What the last finished visit left. */
const lastOf = (state) => (state.last === null ? undefined : state.results[state.last]);

// What the step after the worker added, as a field that is left out when there is none.
/** @param {StageResult | undefined} result @returns {{ added?: string }} */
const addedOf = (result) => (result?.added === undefined ? {} : { added: result.added });

/** @param {Plan} plan @param {string | null} name @returns {Stage} */
function stageOf(plan, name) {
  const stage = name === null ? undefined : plan.stages[name];
  if (stage === undefined) throw broken(`the plan has no stage ${name}`);
  return stage;
}

/** @param {Plan} plan @param {TaskState} state @returns {Edge[]} */
function edgesOf(plan, state) {
  if (state.stage === null) return plan.start;
  const { start = [], to } = stageOf(plan, state.stage);
  return state.opening ? start : to;
}

// The name of the place a call or a record is at: every start is named alike.
/** @param {TaskState} state @returns {string} */
const placeOf = (state) => (state.opening ? START : (state.stage ?? START));

// The scope stage directly around the place of the task, none directly inside the root.
/** @param {Plan} plan @param {TaskState} state @returns {string | undefined} */
const scopeAt = (plan, state) =>
  state.opening ? (state.stage ?? undefined) : plan.stages[state.stage ?? ""]?.scope;

// Record something at the place of the task, which names the nested scope it is inside.
/** @param {Run} run @param {string} type @param {Record<string, unknown>} data */
function note(run, type, data) {
  const scope = scopeAt(run.plan, run.state);
  run.records.push({ type, data: scope === undefined ? data : { ...data, scope } });
}

/** @param {string} message @returns {Fault} */
function broken(message) {
  return fault("invalid", message, "Replay the journal with the plan pinned to this task.");
}

/** @param {Plan} plan @param {TaskState | null} prior @param {EngineInput & { type: "started" }} input @returns {Run} */
function begin(plan, prior, input) {
  if (prior !== null) {
    throw fault("conflict", `task ${prior.id} has already started`, "Read the task instead.");
  }
  // A task begun before workers shared a session has no contextWindow in its record.
  const given = { ...LEFT_OUT, ...input.data };
  const { request: asked, stage: entry, until, from, inherited, workspace } = given;
  if (typeof asked !== "string") throw broken("a task starts with a request as text");
  if ((from === null) !== (inherited === null)) throw broken("from and inherited come together");
  for (const [field, name] of Object.entries({ stage: entry, until })) {
    if (name !== null && !Object.hasOwn(plan.stages, name)) {
      throw fault("invalid", `the plan has no stage ${name}`, "Name a stage of the plan.", field);
    }
  }
  const own = { chain: input.id, dir: null, last: null, results: {} };
  const { chain, dir, last, results } = inherited ?? own;
  /** @type {TaskState} */
  const state = {
    id: input.id,
    chain,
    contextWindow: given.contextWindow ?? "stage",
    from: from === null ? null : { task: from, dir },
    entry,
    until,
    workspace,
    status: "running",
    paused: false,
    request: asked,
    dir: null,
    effects: 0,
    visit: 0,
    stage: null,
    opening: false,
    phase: "edge",
    index: 0,
    effect: null,
    text: null,
    last,
    results,
    gate: null,
    output: null,
    added: null,
    error: null,
  };
  const run = { plan, state, records: [{ type: "started", data: input.data }] };
  if (plan.workspace) ask(run, "workspace", 0);
  else depart(run);
  return run;
}

/** @param {Plan} plan @param {TaskState | null} prior @param {Exclude<EngineInput, { type: "started" }>} input @returns {Run} */
function resume(plan, prior, input) {
  if (prior === null) {
    throw fault("missing", "the task has not started", "Send a start command first.");
  }
  if (input.type === "annotated") {
    // A remark records where the task was and changes nothing, in any status.
    const run = { plan, state: prior, records: [] };
    const visit = placeOf(prior) === START ? null : prior.visit;
    note(run, input.type, { ...input.data, stage: prior.stage, visit });
    return run;
  }
  if (FINAL.includes(prior.status)) {
    throw fault("conflict", `the task is already ${prior.status}`, "Start a new task.");
  }
  /** @type {Run} */
  const run = { plan, state: structuredClone(prior), records: [] };
  if (input.type === "gate.answered") answer(run, input.data);
  else if (input.type === "cancelled") {
    run.records.push({ type: "cancelled", data: input.data });
    finish(run, "cancelled");
  } else if (input.type === "paused" || input.type === "resumed") hold(run, input);
  else settle(run, input);
  return run;
}

/** @param {Run} run @param {(EngineInput & { type: "gate.answered" })["data"]} data */
function answer(run, data) {
  const { state } = run;
  const { gate } = state;
  if (gate === null || gate.id !== data.gate) {
    const next = "Read the task and answer the gate it shows now.";
    throw fault("conflict", `gate ${data.gate} is not open`, next);
  }
  const words = gate.outputs.split(WORD_SEPARATOR);
  if (typeof data.text !== "string" || !words.includes(data.text)) {
    const next = `Answer with exactly one of: ${words.join(", ")}.`;
    throw fault("answer", `gate ${gate.name} does not declare that word`, next);
  }
  const result = state.stage === null ? undefined : state.results[state.stage];
  if (result === undefined) throw broken(`gate ${gate.id} is open on unfinished work`);
  result.answers[gate.name] = { text: data.text, note: data.note };
  const context = { name: gate.name, stage: state.stage, visit: state.visit };
  note(run, "gate.answered", { ...data, ...context });
  state.gate = null;
  state.status = "running";
  if (!state.paused) visitGates(run, state.index + 1);
}

// A paused task keeps its place and its outstanding effect. What an answer led to meanwhile
// follows on resume: only then is a running task without an effect.
/** @param {Run} run @param {Hold} input */
function hold(run, { type, data }) {
  const { state } = run;
  const paused = type === "paused";
  if (state.paused === paused) {
    const message = `the task is ${paused ? "already" : "not"} paused`;
    throw fault("conflict", message, "Read the task to see whether it is paused.");
  }
  run.records.push({ type, data });
  state.paused = paused;
  if (state.status === "running" && state.effect === null) visitGates(run, state.index + 1);
}

// Leave start: for the stage the command named, else along the edges of start.
/** @param {Run} run */
function depart(run) {
  if (run.state.entry === null) leave(run, 0);
  else enter(run, run.state.entry);
}

/** @param {Run} run @param {EngineInput & { type: "prepared" | "returned" | "failed" }} input */
function settle(run, input) {
  const { state, plan } = run;
  const call = request(plan, state);
  if (call === null || call.effect !== input.data.effect) {
    const next = "Drop this result; the task has moved on.";
    throw fault("conflict", `effect ${input.data.effect} is not outstanding`, next);
  }
  const settles = call.kind === "workspace" ? "prepared" : "returned";
  if (input.type !== settles && input.type !== "failed") {
    throw broken(`a ${input.type} result cannot settle a ${call.kind} call`);
  }
  const context = { kind: call.kind, stage: call.stage, visit: call.visit };
  note(run, input.type, { ...input.data, ...context });
  state.effect = null;
  if (input.type === "failed") {
    state.error = input.data.error;
    finish(run, "failed");
  } else advance(run, call, input.data);
}

/** @param {Run} run @param {WorkRequest} call @param {CallOutcome} outcome */
function advance(run, call, outcome) {
  const { state } = run;
  if (call.kind === "workspace") {
    if (typeof outcome.dir !== "string") throw broken("a workspace result carries a directory");
    state.dir = outcome.dir;
    depart(run);
  } else if (call.kind !== "judge") {
    if (typeof outcome.text !== "string") throw broken(`a ${call.kind} result carries text`);
    if (call.kind === "after") return complete(run, outcome.text);
    state.text = outcome.text;
    if (call.kind === "before") ask(run, "work", 0);
    else if (stageOf(run.plan, state.stage).after === undefined) complete(run);
    else ask(run, "after", 0);
  } else if (state.phase === "gate") {
    // A judge said whether the condition of this gate or edge holds.
    if (outcome.yes === true) openGate(run, state.index);
    else visitGates(run, state.index + 1);
  } else if (outcome.yes === true) route(run, state.index);
  else leave(run, state.index + 1);
}

// The work of this visit is finished: its turn returned and the step after it, if any, too.
/** @param {Run} run @param {string} [added] */
function complete(run, added) {
  const { state } = run;
  if (state.stage === null || state.text === null) throw broken("no work to complete");
  const { visit, text } = state;
  state.results[state.stage] = { visit, text, ...(added !== undefined && { added }), answers: {} };
  state.last = state.stage;
  state.text = null;
  visitGates(run, 0);
}

/** @param {Run} run @param {number} index */
function visitGates(run, index) {
  const gate = stageOf(run.plan, run.state.stage).gates[index];
  // A stage is done once each of its gates was answered or skipped: there a task may stop.
  if (gate === undefined && run.state.stage === run.state.until) conclude(run);
  else if (gate === undefined) leave(run, 0);
  else if (gate.when === null) openGate(run, index);
  else ask(run, "gate", index);
}

/** @param {Run} run @param {number} index */
function openGate(run, index) {
  const { state } = run;
  const gate = stageOf(run.plan, state.stage).gates[index];
  if (gate === undefined) throw broken(`stage ${state.stage} has no gate ${index}`);
  const { name, prompt, outputs } = gate;
  state.gate = { id: `${state.id}.v${state.visit}.g${index}`, name, prompt, outputs };
  state.phase = "gate";
  state.index = index;
  state.status = "waiting";
  const context = { stage: state.stage, visit: state.visit };
  note(run, "gate.opened", { gate: state.gate.id, name, prompt, outputs, ...context });
}

// Evaluate the outgoing edges of the current position from `from`; the first true one is taken.
// One that says a line is true when the first line of what the stage left is that line, less the
// white space at its end; the others are judged.
/** @param {Run} run @param {number} from */
function leave(run, from) {
  const { state } = run;
  const edges = edgesOf(run.plan, state);
  const { text = "", added = text } = lastOf(state) ?? {};
  const line = (added.split("\n", 1)[0] ?? "").trimEnd();
  const open = edges.findIndex(({ says = line }, index) => index >= from && says === line);
  const edge = edges[open];
  if (edge === undefined) {
    const next = "Start a new task, or add a condition that covers this result to the factory.";
    const compared = edges.some(({ says }) => says !== undefined);
    const shown = compared ? `, and the line is ${JSON.stringify(line.slice(0, 200))}` : "";
    fail(run, "worker", `no condition of ${placeOf(state)} held${shown}`, next);
  } else if (edge.when === null || edge.says !== undefined) route(run, open);
  else ask(run, "edge", open);
}

/** @param {Run} run @param {number} index */
function route(run, index) {
  const { state } = run;
  const edge = edgesOf(run.plan, state)[index];
  if (edge === undefined) throw broken(`no edge ${index} to follow`);
  const { stage: to, says } = edge;
  const way = { from: placeOf(state), to, edge: index, visit: state.visit };
  note(run, "routed", says === undefined ? way : { ...way, says });
  // An edge to end leaves the scope around the stage, and at the root the task.
  const around = state.stage === null ? undefined : stageOf(run.plan, state.stage).scope;
  if (edge.stage !== END) enter(run, edge.stage);
  else if (around === undefined) conclude(run);
  else enter(run, around, true);
}

// The task completes with the text of its last finished visit and what was added to it.
/** @param {Run} run */
function conclude(run) {
  const { state } = run;
  const result = lastOf(state);
  Object.assign(state, { output: result?.text ?? "", ...addedOf(result) });
  run.records.push({ type: "completed", data: { output: state.output, ...addedOf(result) } });
  finish(run, "completed");
}

// Come to a stage. A scope stage begins at its own start, which counts no visit. Entering a leaf
// counts one, and so does leaving a scope, whose result is what the last visit inside it left.
/** @param {Run} run @param {string} stage @param {boolean} [left] */
function enter(run, stage, left) {
  const { state } = run;
  const entered = stageOf(run.plan, stage);
  const { worker, start, before } = entered;
  const opening = start !== undefined && !left;
  if (!opening && state.visit >= LAST_VISIT) {
    const next = "Start a new task; a task ends before its next visit beyond the limit.";
    return fail(run, "limit", `the task used all ${LAST_VISIT} visits`, next);
  }
  Object.assign(state, { stage, opening, visit: state.visit + (opening ? 0 : 1) });
  if (opening) return leave(run, 0);
  if (start === undefined) {
    const session = sessionOf(run.plan, state, entered);
    note(run, "entered", { stage, visit: state.visit, worker, session });
    return ask(run, before === undefined ? "work" : "before", 0);
  }
  note(run, "exited", { stage, visit: state.visit });
  const inside = lastOf(state);
  state.text = inside?.text ?? null;
  complete(run, inside?.added);
}

// Issue the one outstanding request of the task under the next effect ID.
/** @param {Run} run @param {Phase} phase @param {number} index */
function ask(run, phase, index) {
  const { state } = run;
  state.phase = phase;
  state.index = index;
  state.effects += 1;
  state.effect = `${state.id}.${state.effects}`;
  const call = request(run.plan, state);
  if (call === null) throw broken("an issued effect has a request");
  const { effect, kind, stage, visit } = call;
  const detail =
    call.kind === "workspace"
      ? {}
      : "name" in call
        ? { [kind]: call.name }
        : { worker: call.worker, session: call.session, on: phase, index };
  note(run, "requested", { effect, kind, stage, visit, ...detail });
}

/** @param {Run} run @param {FaultCode} code @param {string} message @param {string} next */
function fail(run, code, message, next) {
  const { state } = run;
  state.error = { code, message, next };
  note(run, "failed", { error: state.error, stage: placeOf(state), visit: state.visit });
  finish(run, "failed");
}

/** @param {Run} run @param {Status} status */
function finish(run, status) {
  Object.assign(run.state, { status, effect: null, gate: null, paused: false });
}
