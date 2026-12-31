const LAST_VISIT = 32;
const START = "start";
const END = "end";
// Where the root's worker judges in a chain begun before workers shared a session. OFS reserves
// this stage name, so no stage has a session under it.
const SCOPE = "foreman";
const WORD_SEPARATOR = " | ";
const LEFT_OUT = { stage: null, until: null, from: null, inherited: null, workspace: null };
// Whom an open gate and a question wait for.
const PERSON = "person";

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
  if (["before", "work", "after", "wait"].includes(state.phase))
    return workRequest(plan, state, turn);
  const worker = leadOf(plan, scopeAt(plan, state));
  const session = sessionOf(plan, state);
  return { ...turn, kind: "judge", worker, session, prompt: conditionAt(plan, state) };
}

// The turn of a visit, a step before or after it, or the wait in its place: the step after it gets
// the text of the turn.
/** @param {Plan} plan @param {TaskState} state @param {CallContext & Preceding} base @returns {WorkRequest} */
function workRequest(plan, state, base) {
  const stage = stageOf(plan, state.stage);
  const { phase: kind, text } = state;
  if (kind === "before" || kind === "after" || kind === "wait") {
    const name = stage[kind];
    if (name === undefined) throw broken(`no function for ${kind} at ${state.stage}`);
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
  if (state.asked.length > 0) turn.asked = state.asked;
  if (state.unattended || stage.unattended) turn.unattended = true;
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
    unattended: given.unattended === true,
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
    waits: null,
    asked: [],
    way: null,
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
  if (input.type === "gate.answered" || input.type === "wait.answered") answer(run, input);
  else if (input.type === "cancelled") {
    run.records.push({ type: "cancelled", data: input.data });
    finish(run, "cancelled");
  } else if (input.type === "paused" || input.type === "resumed") hold(run, input);
  else settle(run, input);
  return run;
}

// A person answers the open gate, the question of a turn, or in place of the stage that waits.
/** @param {Run} run @param {Answered} input */
function answer(run, { type, data }) {
  const { state } = run;
  const { gate, waits, stage, visit } = state;
  if (waits === null || (gate?.id ?? waits.gate) !== data.gate) {
    const next = "Read the task and answer the gate it shows now.";
    throw fault("conflict", `gate ${data.gate} is not open`, next);
  }
  const words = gate?.outputs.split(WORD_SEPARATOR) ?? waits.ways?.map((way) => way.answer);
  const { text, note: remark } = data;
  // A question takes any words.
  if (typeof text !== "string" || !(words?.includes(text) ?? text.trim() !== "")) {
    const form = words === undefined ? "a text that is not blank" : `one of: ${words.join(", ")}`;
    throw fault("answer", `${waits.for} does not take that answer`, `Answer with exactly ${form}.`);
  }
  note(run, type, { ...data, ...(gate && { name: gate.name }), stage, visit });
  Object.assign(state, { gate: null, waits: null, status: "running", effect: null });
  reply(run, gate, waits.question, { text, note: remark });
}

// What an answer leads to. After that of a question its turn goes on. A person who has said a way
// of a stage that waits chose it, so nobody judges it, and the text of the visit is what the
// function would have returned: the line of the way, and the note after it.
/** @param {Run} run @param {OpenGate | null} gate @param {Question | undefined} asked @param {Answer} given */
function reply(run, gate, asked, given) {
  const { state } = run;
  if (gate !== null) {
    const result = lastOf(state);
    if (result === undefined) throw broken(`gate ${gate.id} is open on unfinished work`);
    result.answers[gate.name] = given;
    return goOn(run);
  }
  const { prompt = "", to } = stageOf(run.plan, state.stage);
  state.asked.push({ question: asked?.question ?? prompt, ...given });
  if (asked !== undefined) return goOn(run);
  state.way = to.findIndex((edge) => answerOf(edge) === given.text);
  const left = [to[state.way]?.says, given.note?.trim() ? given.note : undefined];
  state.text = left.filter((line) => line !== undefined).join("\n");
  complete(run);
}

// The word a person says for an edge of a stage that waits.
/** @param {Edge} edge @returns {string} */
const answerOf = ({ says, stage }) => says ?? stage;

// What follows an answer or finished work, which waits while the task is paused: the turn that
// asked is made once more, or the next gate is visited.
/** @param {Run} run */
function goOn(run) {
  const { state } = run;
  if (state.paused) return;
  if (state.phase === "work") ask(run, "work", 0);
  else visitGates(run, state.index + 1);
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
  if (state.status === "running" && state.effect === null) goOn(run);
}

// Leave start: for the stage the command named, else along the edges of start.
/** @param {Run} run */
function depart(run) {
  if (run.state.entry === null) leave(run, 0);
  else enter(run, run.state.entry);
}

/** @param {Run} run @param {EngineInput & { type: "prepared" | "returned" | "failed" } | Waiting} input */
function settle(run, input) {
  const { state, plan } = run;
  const call = request(plan, state);
  if (call === null || call.effect !== input.data.effect) {
    const next = "Drop this result; the task has moved on.";
    throw fault("conflict", `effect ${input.data.effect} is not outstanding`, next);
  }
  if (input.type === "wait.began" || input.type === "wait.ended") return report(run, call, input);
  const settles = call.kind === "workspace" ? "prepared" : "returned";
  if (input.type !== settles && input.type !== "failed") {
    throw broken(`a ${input.type} result cannot settle a ${call.kind} call`);
  }
  const context = { kind: call.kind, stage: call.stage, visit: call.visit };
  note(run, input.type, { ...input.data, ...context });
  Object.assign(state, { effect: null, waits: null, status: "running" });
  if (input.type === "failed") {
    state.error = input.data.error;
    finish(run, "failed");
  } else advance(run, call, input.data);
}

// The outstanding call says that it waits, or that it goes on. The same wait again leaves no record.
/** @param {Run} run @param {WorkRequest} call @param {Waiting} input */
function report(run, call, { type, data }) {
  const { state, plan } = run;
  const { waits } = state;
  const { effect, kind, stage, visit } = call;
  if (type === "wait.ended") {
    if (waits === null) return;
    note(run, type, { effect, kind, stage, visit, by: data.by });
    return void Object.assign(state, { waits: null, status: "running" });
  }
  const leaf = kind === "wait" ? stageOf(plan, stage) : undefined;
  const { for: what, says } = data;
  const who = data.who ?? leaf?.who ?? null;
  if (waits?.for === what && waits.who === who) state.waits = { ...waits, says };
  else wait(run, call, { for: what, who, says, ...(leaf && { gate: effect, ways: waysOf(leaf) }) });
}

// The ways a person can say in place of a stage that waits: of two with one word only the first.
/** @param {Stage} stage @returns {Way[]} */
function waysOf({ to }) {
  const ways = to.map((edge) => ({ answer: answerOf(edge), to: edge.stage, when: edge.when }));
  return ways.filter(({ answer: word }, i) => ways.findIndex((way) => way.answer === word) === i);
}

/** @param {Run} run @param {WorkRequest} call @param {Waits} waits */
function wait(run, { effect, kind, stage, visit }, waits) {
  const { ways: _ways, question: _question, ...said } = waits;
  note(run, "wait.began", { effect, kind, stage, visit, ...said });
  Object.assign(run.state, { status: "waiting", waits });
}

/** @param {Run} run @param {WorkRequest} call @param {CallOutcome} outcome */
function advance(run, call, outcome) {
  const { state } = run;
  if (call.kind === "workspace") {
    if (typeof outcome.dir !== "string") throw broken("a workspace result carries a directory");
    state.dir = outcome.dir;
    depart(run);
  } else if (outcome.question !== undefined) {
    const { question } = outcome;
    const waits = { for: "question", who: PERSON, says: question.question, gate: call.effect };
    wait(run, call, { ...waits, question });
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

// The work of this visit is finished: its turn returned and the step after it, if any, too. What
// a person answered meanwhile stands in its answers, before those of its gates.
/** @param {Run} run @param {string} [added] */
function complete(run, added) {
  const { state } = run;
  if (state.stage === null || state.text === null) throw broken("no work to complete");
  const { visit, text, asked } = state;
  const answers = Object.fromEntries(asked.map(({ question, ...said }) => [question, said]));
  state.results[state.stage] = { visit, text, ...(added !== undefined && { added }), answers };
  Object.assign(state, { last: state.stage, text: null, asked: [], phase: "gate", index: -1 });
  goOn(run);
}

/** @param {Run} run @param {number} index */
function visitGates(run, index) {
  const gate = stageOf(run.plan, run.state.stage).gates[index];
  // A stage is done once each of its gates was answered or skipped: there a task may stop.
  if (gate === undefined && run.state.stage === run.state.until) conclude(run);
  else if (gate === undefined && run.state.way !== null) route(run, run.state.way);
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
  const waits = { for: name, who: PERSON, says: prompt };
  Object.assign(state, { phase: "gate", index, status: "waiting", waits });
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
  state.way = null;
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
  const { worker, start, before, wait: name } = entered;
  const opening = start !== undefined && !left;
  if (!opening && state.visit >= LAST_VISIT) {
    const next = "Start a new task; a task ends before its next visit beyond the limit.";
    return fail(run, "limit", `the task used all ${LAST_VISIT} visits`, next);
  }
  Object.assign(state, { stage, opening, visit: state.visit + (opening ? 0 : 1) });
  if (opening) return leave(run, 0);
  if (start === undefined) {
    const staff = name ? { wait: name } : { worker, session: sessionOf(run.plan, state, entered) };
    note(run, "entered", { stage, visit: state.visit, ...staff });
    return ask(run, name ? "wait" : before === undefined ? "work" : "before", 0);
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
  Object.assign(run.state, { status, effect: null, gate: null, waits: null, paused: false });
}
