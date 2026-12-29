type JsonObject = Record<string, unknown>;

type Report = (data: JsonObject) => void;

type Versioned = { version: string };

/** A function the operator wires at startup. The host checks what it returns before recording it. */
type TrustedFunction = ((input: JsonObject, signal: AbortSignal, report: Report) => Promise<unknown>) &
  Versioned;

type Limits = { stall: number; wall?: number };

type HostOptions = {
  home: string;
  turn: TrustedFunction;
  checks: Record<string, TrustedFunction>;
  workspace?: TrustedFunction;
  limits?: Partial<Limits>;
  human: object;
};

type Bound = Required<Pick<HostOptions, "home" | "turn" | "checks" | "human">> & {
  workspace: TrustedFunction | undefined;
  limits: Limits;
};

type StartCommand = { kind: "start"; key: string; dir: string; request: string; by: string | null };

type AnswerCommand = {
  kind: "answer";
  key: string;
  id: string;
  gate: string;
  text: unknown;
  note: string | null;
  by: string | null;
};

type CancelCommand = { kind: "cancel"; key: string; id: string; by: string | null };

type Command = StartCommand | AnswerCommand | CancelCommand;

type Snapshot = {
  id: string;
  status: Status;
  seq: number;
  stage?: string;
  dir?: string;
  gate?: OpenGate;
  output?: string;
  error?: FaultData;
};

type TaskEvent = { id: string; seq: number; pos: number; type: string; data: JsonObject };

type ProgressItem = { id: string; type: "progress"; data: JsonObject };

type FeedItem = TaskEvent | ProgressItem;

type FeedResult = IteratorResult<FeedItem, undefined>;

type Feed = AsyncIterableIterator<FeedItem, undefined, undefined>;

type Subscriber = {
  /** A task, or null for the home feed. */
  id: string | null;
  /** The last seq (task) or pos (home) delivered. */
  cursor: number;
  state: "replay" | "live" | "done";
  /** The last seq or pos that was committed when the watcher subscribed. */
  replayed: number;
  /** The task had ended when the watcher subscribed. */
  finished: boolean;
  /** Why the host stopped, for a watcher that was open when it did. */
  failure: Fault | null;
  page: TaskEvent[];
  items: FeedItem[];
  wake: (() => void) | null;
};

type PinnedVersions = { turn: string; workspace: string | null; checks: Record<string, string> };

type Pinned = Compiled & { versions: PinnedVersions };

type RunningCall = { effect: string; abort: AbortController };

type Task = {
  id: string;
  pinned: Pinned;
  state: TaskState;
  seq: number;
  /** Why the open host refuses to dispatch this task, derived when the task is loaded. */
  held: FaultData | null;
  running: RunningCall | null;
};

type Entry = {
  id: string;
  seq: number;
  records: EngineRecord[];
  command?: { key: string; content: string };
  pinned?: Pinned;
};

type CallOptions = { abort: AbortController; limits: Limits; report: Report };

type Dispatch = { fn: TrustedFunction; input: JsonObject; binding: string };

type Api = {
  send: (command: unknown, authority?: unknown) => Promise<Snapshot>;
  read: (id: unknown) => Promise<Snapshot>;
  watch: (id: unknown, after?: unknown) => Feed;
  close: () => Promise<void>;
};

/** Where a replay of one task's journal stands: the state so far and the records still expected. */
type Replay = { state: TaskState | null; expected: EngineRecord[]; seq: number };
