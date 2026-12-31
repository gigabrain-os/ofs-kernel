type JsonObject = Record<string, unknown>;

type Report = (data: JsonObject) => void;

/** What the host does with a report: what it says of waiting is null when it says nothing. */
type Reported = (data: JsonObject, waiting: Waiting | null) => void;

type Versioned = { version: string };

/** A function the operator wires at startup. The host checks what it returns before recording it. */
type TrustedFunction = ((input: JsonObject, signal: AbortSignal, report: Report) => Promise<unknown>) &
  Versioned & {
    /** On turn: the names of the settings it enforces. */
    enforces?: unknown;
    /** On turn: true when it heeds folder. */
    folders?: unknown;
    /** On workspace: true when it also makes a directory for a task without repositories. */
    bare?: unknown;
  };

type Limits = { stall: number; wall?: number };

type HostOptions = {
  home: string;
  turn: TrustedFunction;
  before?: Record<string, TrustedFunction>;
  after?: Record<string, TrustedFunction>;
  wait?: Record<string, TrustedFunction>;
  workspace?: TrustedFunction;
  limits?: Partial<Limits>;
  human: object;
};

type Bound = Required<Pick<HostOptions, "home" | "turn" | "before" | "after" | "wait" | "human">> & {
  workspace: TrustedFunction | undefined;
  limits: Limits;
  /** The copy of turn.enforces made at open. */
  enforces: string[];
  /** Whether turn.folders was true at open. */
  folders: boolean;
};

type StartCommand = {
  kind: "start";
  key: string;
  dir: string;
  request: string;
  stage: string | null;
  until: string | null;
  from: string | null;
  /** Absent when the command gave none, so its content is what it was before the field. */
  unattended?: true;
  workspace: JsonObject | null;
  by: string | null;
};

type AnswerCommand = {
  kind: "answer";
  key: string;
  id: string;
  gate: string;
  text: unknown;
  note: string | null;
  by: string | null;
};

type MarkCommand = { kind: "cancel" | "pause" | "resume"; key: string; id: string; by: string | null };

type AnnotateCommand = {
  kind: "annotate";
  key: string;
  id: string;
  type: string;
  data: JsonObject;
  by: string | null;
};

type Command = StartCommand | AnswerCommand | MarkCommand | AnnotateCommand;

type Snapshot = {
  id: string;
  status: Status;
  seq: number;
  stage?: string;
  dir?: string;
  gate?: OpenGate;
  waits?: Waits & { since: string };
  output?: string;
  added?: string;
  error?: FaultData;
  paused?: true;
};

type TaskEvent = { id: string; seq: number; pos: number; type: string; data: JsonObject };

type ProgressItem = { id: string; type: "progress"; data: JsonObject };

type FeedItem = TaskEvent | ProgressItem;

type FeedResult = IteratorResult<FeedItem, undefined>;

type Feed = AsyncIterableIterator<FeedItem, undefined, undefined>;

type Subscriber = {
  /** A task, or null for the home feed and before the watcher has subscribed. */
  id: string | null;
  /** The last seq (task) or pos (home) delivered. */
  cursor: number;
  /** What was published since the watcher subscribed and is not delivered yet. */
  items: FeedItem[];
  wake: (() => void) | null;
  done: boolean;
  /** Why the host stopped, for a watcher that was open when it did. */
  failure: Fault | null;
};

type PinnedVersions = {
  turn: string;
  workspace: string | null;
  /** Each absent in the row of a task begun before a leaf could name one. */
  before?: Record<string, string>;
  after?: Record<string, string>;
  wait?: Record<string, string>;
};

type Pinned = Compiled & { hash: string; versions: PinnedVersions };

/** effect is null once the call was aborted: what it comes to is dropped. */
type RunningCall = { effect: string | null; abort: AbortController };

type Task = {
  id: string;
  pinned: Pinned;
  state: TaskState;
  seq: number;
  /** Why the open host refuses to dispatch this task, derived when the task is loaded. */
  held: FaultData | null;
  running: RunningCall | null;
  /** When each type of event was last recorded. */
  at: Record<string, string>;
};

type Entry = {
  id: string;
  seq: number;
  records: EngineRecord[];
  /** The key of the command and the hash of its content. */
  command?: { key: string; hash: string };
  /** What a new task is pinned to: the hash and text of its compilation, and its versions. */
  pinned?: Pinned & { text: string };
};

type CallOptions = { effect: string; abort: AbortController; limits: Limits; report: Reported };

type Dispatch = { fn: TrustedFunction; input: JsonObject; binding: string };

type Api = {
  send: (command: unknown, authority?: unknown) => Promise<Snapshot>;
  read: (id: unknown) => Promise<Snapshot>;
  watch: (id: unknown, after?: unknown) => Feed;
  close: () => Promise<void>;
};
