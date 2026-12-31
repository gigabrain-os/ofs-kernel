import { randomUUID } from "node:crypto";
import { FINAL, fault, reduce, request } from "../engine/reduce.mjs";
import { compile } from "../ofs/index.mjs";
import { EXTENSION } from "../ofs/profile.mjs";
import { call, failure, outcome } from "./calls.mjs";
import { normalize } from "./commands.mjs";
import { Feeds } from "./feeds.mjs";
import { hashOf, Journal } from "./journal.mjs";

const RECOVER = "Make the home writable, open it again and send the command again with its key.";
const REOPEN = "Open the home again.";
const MARKS = /** @type {const} */ ({ cancel: "cancelled", pause: "paused", resume: "resumed" });
// The settings of a worker a turn function may enforce, in the order a refusal names them.
/** @type {(keyof Settings)[]} */
export const SETTINGS = ["harness", "runner", "secrets", "mcpServers", "hooks", "networkPolicy"];

/** One open host: the single writer of a home, its unfinished tasks and their running calls. */
export class Runtime {
  #bound;
  #journal;
  #feeds;
  /** @type {Map<string, Task>} */
  #unfinished = new Map();
  #closed = false;
  /** @type {Fault | null} */
  #stopped = null;

  /** @param {Bound} bound */
  constructor(bound) {
    this.#bound = bound;
    this.#journal = new Journal(bound.home);
    this.#feeds = new Feeds(this.#journal, (id) => this.#unfinished.has(id));
    try {
      for (const id of this.#journal.unfinished()) this.#unfinished.set(id, this.#load(id));
    } catch (error) {
      // A host that does not open leaves the home free for the next one.
      this.#journal.close();
      throw error;
    }
    // Work resumes after the caller has the API, so a client that only reads starts no call.
    setImmediate(() => {
      for (const task of this.#unfinished.values()) this.#dispatch(task);
    });
  }

  /** @param {unknown} command @param {unknown} authority @returns {Promise<Snapshot>} */
  async send(command, authority) {
    this.#requireOpen();
    const sent = normalize(command);
    if (sent.kind !== "start" && authority !== this.#bound.human) {
      const next = "Send it from the terminal that holds the human capability.";
      throw fault("forbidden", `${sent.kind} needs the human capability of this open host`, next);
    }
    const hash = hashOf(JSON.stringify(sent));
    const repeated = this.#repeated(sent.key, hash);
    if (repeated !== null) return repeated;
    if (sent.kind === "start") return this.#start(sent, hash);
    const task = this.#find(sent.id);
    const { by } = sent;
    /** @type {EngineInput} */
    const input =
      sent.kind === "answer"
        ? {
            type: task.state.gate === null ? "wait.answered" : "gate.answered",
            data: { gate: sent.gate, text: sent.text, note: sent.note, by },
          }
        : sent.kind === "annotate"
          ? { type: "annotated", data: { type: sent.type, data: sent.data, by } }
          : { type: MARKS[sent.kind], data: { by } };
    const step = reduce(task.pinned.plan, task.state, input);
    this.#record(task, step, { command: { key: sent.key, hash } });
    return snapshot(task);
  }

  /** @param {unknown} id @returns {Snapshot} */
  read(id) {
    this.#requireOpen();
    if (typeof id !== "string" || id === "") {
      throw fault("invalid", "read takes a nonempty task ID", "Pass the ID that start returned.");
    }
    return snapshot(this.#find(id));
  }

  /** @param {unknown} id @param {unknown} after @returns {Feed} */
  watch(id, after) {
    return this.#feeds.watch(id, after);
  }

  // Release the home. With a cause the host stops: open watchers and later calls reject with it.
  /** @param {Fault} [cause] */
  close(cause) {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopped = cause ?? null;
    for (const task of this.#unfinished.values()) task.running?.abort.abort();
    this.#feeds.close(cause);
    this.#journal.close();
  }

  #requireOpen() {
    if (this.#stopped !== null) throw this.#stopped;
    if (this.#closed) throw fault("conflict", "this host is closed", REOPEN);
  }

  // The snapshot of the task an earlier command with this key acted on, or null for a new key.
  /** @param {string} key @param {string} hash @returns {Snapshot | null} */
  #repeated(key, hash) {
    const earlier = this.#journal.command(key);
    if (earlier === null) return null;
    if (earlier.hash !== hash) {
      const next = "Use a new key for a new command, or repeat the earlier command exactly.";
      throw fault("conflict", `key ${key} already carries another command`, next, "key");
    }
    return snapshot(this.#find(earlier.id));
  }

  /** @param {StartCommand} sent @param {string} hash @returns {Promise<Snapshot>} */
  async #start(sent, hash) {
    const compiled = await compile(sent.dir);
    // Compiling read files; the home may have changed meanwhile.
    this.#requireOpen();
    const repeated = this.#repeated(sent.key, hash);
    if (repeated !== null) return repeated;
    this.#requireEnforced(compiled);
    const text = JSON.stringify(compiled);
    const plan = hashOf(text);
    const pinned = pinnedAs({ ...compiled, hash: plan, versions: this.#pin(compiled.plan) });
    const {
      dir: factory,
      request: asked,
      by,
      stage,
      from,
      until,
      unattended = null,
      workspace,
    } = sent;
    if (workspace !== null && !compiled.plan.workspace) {
      const next = "Leave workspace out, or start a factory that declares repositories.";
      throw fault("invalid", "workspace needs a factory with repositories", next, "workspace");
    }
    const named = from === null ? null : this.#find(from).state;
    if (named !== null && !FINAL.includes(named.status)) {
      const next = "Continue a task once it has completed, failed or been cancelled.";
      throw fault("conflict", `task ${from} has not ended`, next, "from");
    }
    // What the named task finished is older than any work of this one: visit 0.
    const kept = Object.entries(named?.results ?? {})
      .filter(([name]) => Object.hasOwn(compiled.plan.stages, name))
      .map(([name, result]) => [name, { ...result, visit: 0 }]);
    const results = Object.fromEntries(kept);
    const inherited = named && { chain: named.chain, dir: named.dir, last: named.last, results };
    const id = randomUUID();
    // A chain keeps the sessions it has, also one begun before workers shared them.
    const contextWindow = named?.contextWindow ?? "worker";
    const begun = {
      factory,
      request: asked,
      by,
      stage,
      from,
      until,
      unattended,
      workspace,
      inherited,
    };
    const data = { ...begun, contextWindow, plan };
    const step = reduce(pinned.plan, null, { type: "started", id, data });
    /** @type {Task} */
    const task = { id, pinned, state: step.state, seq: 0, held: null, running: null, at: {} };
    this.#record(task, step, { command: { key: sent.key, hash }, pinned: { ...pinned, text } });
    return snapshot(task);
  }

  // Refuse a compilation in which a worker the blueprint names has a setting turn does not
  // enforce: one that is not null and, a network policy apart, not empty. Refuse one with a leaf
  // in a folder of its own while turn does not heed that.
  /** @param {Compiled} compiled */
  #requireEnforced({ plan, workers }) {
    const staff = [plan.worker, ...Object.values(plan.stages).map((stage) => stage.worker)];
    for (const worker of staff) {
      const lacking = SETTINGS.find((name) => {
        const unset = name === "networkPolicy" ? ["null"] : ["null", "[]", "{}"];
        const value = JSON.stringify(workers[worker]?.settings[name]);
        return !unset.includes(value) && !this.#bound.enforces.includes(name);
      });
      if (lacking !== undefined) {
        const next = "Bind a turn function whose .enforces names the setting, or take it out.";
        const message = `worker ${worker} needs ${lacking}, which turn does not enforce`;
        throw fault("unsupported", message, next, "turn.enforces");
      }
    }
    if (!this.#bound.folders && Object.values(plan.stages).some((stage) => stage.folder)) {
      const next = "Bind a turn function that heeds folder and says .folders = true.";
      const message = "a leaf has folder: own, which turn does not say it heeds";
      throw fault("unsupported", message, next, "turn.folders");
    }
  }

  // The versions of the functions this plan calls, as bound now.
  /** @param {Plan} plan @returns {PinnedVersions} */
  #pin(plan) {
    const { turn, workspace } = this.#bound;
    /** @param {"before" | "after" | "wait"} field @returns {Record<string, string>} */
    const versions = (field) => {
      const bound = this.#bound[field];
      const pinned = Object.create(null);
      for (const [name, stage] of Object.entries(plan.stages)) {
        const called = stage[field];
        if (called === undefined) continue;
        const fn = Object.hasOwn(bound, called) ? bound[called] : undefined;
        if (fn === undefined) {
          let at = `stages.${name}`;
          for (let { scope } = stage; scope !== undefined; scope = plan.stages[scope]?.scope)
            at = `stages.${scope}.${at}`;
          const path = `factory.yaml.blueprint.${at}.${EXTENSION}.${field}`;
          const next = `Bind ${field}.${called} when opening the host, then start again.`;
          throw fault("unbound", `no ${field} is bound under the name ${called}`, next, path);
        }
        pinned[called] = fn.version;
      }
      return pinned;
    };
    const steps = { before: versions("before"), after: versions("after"), wait: versions("wait") };
    if (plan.workspace && workspace === undefined) {
      const next = "Bind a workspace function when opening the host, then start again.";
      const message = "the factory declares repositories and no workspace function is bound";
      throw fault("unbound", message, next, "factory.yaml.repositories");
    }
    const asked = plan.workspace || workspace?.bare === true;
    const space = asked && workspace !== undefined ? workspace.version : null;
    return { turn: turn.version, workspace: space, ...steps };
  }

  /** @param {string} id @returns {Task} */
  #find(id) {
    return this.#unfinished.get(id) ?? this.#load(id);
  }

  // Derive a task from its journal, and refuse a journal the reducer does not reproduce. An event
  // the reducer did not announce is the next recorded input; the records it emits for that input
  // have to be the events that follow, field for field.
  /** @param {string} id @returns {Task} */
  #load(id) {
    const stored = this.#journal.pinned(id);
    if (stored === null) {
      throw fault("missing", `no task ${id} in this home`, "Check the ID, or start the task.");
    }
    const pinned = pinnedAs(stored);
    /** @type {TaskState | null} */
    let state = null;
    /** @type {EngineRecord[]} */
    let expected = [];
    let seq = 0;
    /** @type {Task["at"]} */
    const at = {};
    for (
      let page = this.#journal.page(id, 0);
      page.length > 0;
      page = this.#journal.page(id, seq)
    ) {
      for (const { type, data, ...event } of page) {
        seq = event.seq;
        at[type] = String(data.at);
        try {
          if (expected.length === 0) {
            const input = /** @type {EngineInput} */ ({ type, id, data });
            ({ state, records: expected } = reduce(pinned.plan, state, input));
          }
          // The one reference to the compilation: started names the one the task row names.
          if (type === "started" && data.plan !== pinned.hash) throw new Error("other");
          const record = expected.shift();
          const announced = { type: record?.type, data: { ...record?.data, at: data.at } };
          if (JSON.stringify(announced) !== JSON.stringify({ type, data }))
            throw new Error("other");
        } catch {
          const next = "Restore the journal from a copy; its events and its pinned plan disagree.";
          throw fault("unsupported", `event ${seq} of task ${id} does not replay`, next);
        }
      }
    }
    if (state === null) throw fault("unsupported", `task ${id} has no events`, REOPEN);
    return { id, pinned, state, seq, held: this.#heldBy(pinned, state), running: null, at };
  }

  /** @param {Pinned} pinned @param {TaskState} state @returns {FaultData | null} */
  #heldBy({ versions }, state) {
    const { turn, before, after, wait, workspace } = this.#bound;
    const bindings = [
      { name: "turn", version: versions.turn, now: turn.version },
      ...pinnedTo("before", versions.before ?? {}, before),
      ...pinnedTo("after", versions.after ?? {}, after),
      ...pinnedTo("wait", versions.wait ?? {}, wait),
    ];
    if (versions.workspace !== null && state.dir === null) {
      bindings.push({ name: "workspace", version: versions.workspace, now: workspace?.version });
    }
    const changed = bindings.find(({ version, now }) => version !== now);
    if (changed === undefined) return null;
    const message = `${changed.name} is pinned at version ${changed.version}, this host binds ${changed.now ?? "none"}`;
    const next = "Open the home with the pinned version to continue the task, or cancel it.";
    return { code: "unbound", message, next };
  }

  // Record one step of a task: append, publish, then let the next call start.
  /** @param {Task} task @param {Step} step @param {Pick<Entry, "command" | "pinned">} [extra] */
  #record(task, step, extra) {
    const at = new Date().toISOString();
    const records = step.records.map(({ type, data }) => ({ type, data: { ...data, at } }));
    const events = this.#append(task, { id: task.id, seq: task.seq, records, ...extra });
    task.state = step.state;
    task.seq += events.length;
    for (const { type } of events) task.at[type] = at;
    if (FINAL.includes(task.state.status)) this.#unfinished.delete(task.id);
    else this.#unfinished.set(task.id, task);
    // First, since whoever hears an abort may send a command of its own.
    this.#feeds.publish(events);
    // A call the task no longer waits for is aborted, and is in the way until its function settles.
    if (task.running !== null && task.running.effect !== step.request?.effect) {
      task.running.effect = null;
      task.running.abort.abort();
    }
    // Dispatch waits for the next turn of the event loop, after the commit is visible to watchers.
    setImmediate(() => this.#dispatch(task));
  }

  /** @param {Task} task @param {Entry} entry @returns {TaskEvent[]} */
  #append(task, entry) {
    try {
      return this.#journal.append(entry);
    } catch (cause) {
      // A start the journal refuses for a damaged compilation wrote nothing; the host goes on.
      if (cause instanceof Error && "next" in cause) throw cause;
      const effect = entry.records[0]?.data.effect;
      const write = typeof effect === "string" ? `the result of effect ${effect}` : "a command";
      throw this.#stop(`the journal did not take ${write} for task ${task.id}`, cause);
    }
  }

  // Start the outstanding call of a task unless it is held, running or has none.
  /** @param {Task} task */
  #dispatch(task) {
    const pending = request(task.pinned.plan, task.state);
    if (this.#closed || task.held !== null || task.running !== null || pending === null) return;
    const running = { effect: pending.effect, abort: new AbortController() };
    task.running = running;
    void this.#perform(task, pending, running);
  }

  // Make the call and record what came of it, with the binding called, the time it took and, for a
  // turn, the UTF-8 size of its input.
  /** @param {Task} task @param {WorkRequest} pending @param {RunningCall} running */
  async #perform(task, pending, running) {
    try {
      const { fn, input, binding } = this.#prepare(task, pending);
      const { stage, visit, effect, kind } = pending;
      const turn = kind === "work" || kind === "judge";
      const size = turn ? { bytes: Buffer.byteLength(JSON.stringify(input)) } : {};
      /** @type {Reported} */
      const report = (data, waiting) => {
        const step = waiting && reduce(task.pinned.plan, task.state, waiting);
        if (step?.records.length) this.#record(task, step);
        else if (step) task.state = step.state;
        const item = { ...data, effect, stage, visit };
        this.#feeds.publish([{ id: task.id, type: "progress", data: item }]);
      };
      const began = performance.now();
      const { abort } = running;
      const { limits } = this.#bound;
      const { type, data } = await call(fn, input, { effect, abort, limits, report })
        .then((returned) => outcome(pending, returned))
        .catch((error) => failure(pending, error));
      if (this.#closed) return;
      task.running = null;
      // What an aborted call came to is dropped. A task resumed meanwhile makes it again.
      if (running.effect === null) return this.#dispatch(task);
      const measured = { binding, elapsed: Math.round(performance.now() - began), ...size };
      const settled = /** @type {EngineInput} */ ({ type, data: { ...data, ...measured } });
      this.#record(task, reduce(task.pinned.plan, task.state, settled));
      // A call that is out of time still runs. It hears so only now, when no answer can come in between.
      if (type === "failed") abort.abort();
    } catch (cause) {
      this.#stop(`effect ${pending.effect} of task ${task.id} did not complete`, cause);
    }
  }

  // Stop the host on a failure that leaves memory and journal possibly apart. The journal is the
  // truth: the next open replays it and makes each pending call again under the same effect ID.
  /** @param {string} what @param {unknown} cause @returns {Fault} */
  #stop(what, cause) {
    if (this.#stopped !== null) return this.#stopped;
    const reason = cause instanceof Error ? cause.message : String(cause);
    const next = `${RECOVER} A pending call is made again under the same effect ID.`;
    const stopped = fault("uncertain", `the host stopped: ${what} (${reason})`, next);
    this.close(stopped);
    return stopped;
  }

  // The function to call and its input. The input is a copy, so a function that writes into it
  // changes neither the task nor what a repeated call receives.
  /** @param {Task} task @param {WorkRequest} pending @returns {Dispatch} */
  #prepare(task, pending) {
    const { pinned, state } = task;
    const { turn, workspace } = this.#bound;
    const { effect, stage, visit } = pending;
    const common = { effect, task: task.id, request: state.request };
    if (pending.kind === "workspace") {
      const { repositories } = pinned;
      const input = { ...common, repositories, workspace: state.workspace, from: state.from };
      return dispatchTo(workspace, "workspace", input);
    }
    // A judge call has the stage of the leaf and works in no folder.
    const folder = pending.kind === "judge" ? undefined : pinned.plan.stages[stage]?.folder;
    const place = { stage, visit, dir: state.dir, ...(folder && { folder }) };
    const shared = { ...common, ...place, results: state.results };
    if ("name" in pending) {
      const { kind, name, ...own } = pending;
      // The same in a call made again: a wait may count from when it was first asked for.
      const given = kind === "wait" ? { ...own, since: task.at.requested } : own;
      return dispatchTo(this.#bound[kind][name], `${kind}:${name}`, { ...shared, ...given });
    }
    const { kind, worker, session, prompt } = pending;
    const staffed = Object.hasOwn(pinned.workers, worker) ? pinned.workers[worker] : undefined;
    if (staffed === undefined) {
      const message = `the pinned plan of task ${task.id} has no worker ${worker}`;
      throw fault("unsupported", message, REOPEN);
    }
    // A turn receives the whole request of the engine beside the pinned model and prompt of its
    // worker, with its fields in the order API 1 names them.
    const { model, settings, system } = staffed;
    const named = { kind, worker, model, settings, session, system, prompt };
    return dispatchTo(turn, "turn", { ...shared, ...named, ...pending });
  }
}

// A task has a directory when a version of workspace was pinned at its start. The compilation says
// only whether its factory needs one, and its text and hash stay as they are.
/** @param {Pinned} pinned @returns {Pinned} */
function pinnedAs(pinned) {
  const workspace = pinned.versions.workspace !== null;
  return { ...pinned, plan: { ...pinned.plan, workspace } };
}

// The functions of one kind a task is pinned to, each beside the version this host binds.
/** @param {string} kind @param {Record<string, string>} pinned @param {Bound["before"]} bound */
function pinnedTo(kind, pinned, bound) {
  return Object.entries(pinned).map(([name, version]) => {
    const now = Object.hasOwn(bound, name) ? bound[name]?.version : undefined;
    return { name: `${kind} ${name}`, version, now };
  });
}

/** @param {TrustedFunction | undefined} fn @param {string} name @param {JsonObject} input @returns {Dispatch} */
function dispatchTo(fn, name, input) {
  if (fn === undefined) throw fault("unbound", `no ${name} function is bound`, REOPEN);
  return { fn, input: structuredClone(input), binding: `${name}@${fn.version}` };
}

// What a client may see of a task, as a copy: a client that edits it changes nothing in the host.
/** @param {Task} task @returns {Snapshot} */
function snapshot({ state, seq, held, at }) {
  /** @type {Snapshot} */
  const view = { id: state.id, status: state.status, seq };
  if (state.stage !== null) view.stage = state.stage;
  if (state.dir !== null) view.dir = state.dir;
  if (state.gate !== null) view.gate = state.gate;
  const since = at[state.gate === null ? "wait.began" : "gate.opened"] ?? "";
  if (state.waits !== null) view.waits = { ...state.waits, since };
  if (state.output !== null) view.output = state.output;
  if (state.added !== null) view.added = state.added;
  // A hold stands only while work or a gate lies ahead; a finished task shows its outcome.
  const error = state.error ?? (FINAL.includes(state.status) ? null : held);
  if (error !== null) view.error = error;
  if (state.paused) view.paused = true;
  return structuredClone(view);
}
