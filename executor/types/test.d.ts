type Wired = Wiring & { calls: JsonObject[] };

/** What the host hands a trusted function in these tests, with the signal and the reporter beside it. */
type TrustedInput = {
  effect: string;
  task: string;
  request: string;
  kind: "work" | "judge";
  stage: string;
  visit: number;
  prompt: string;
  answers: Record<string, { text: string; note: string | null }>;
  results: Record<string, { text: string }>;
  asked?: Asked[];
  signal: AbortSignal;
  report: Report;
};

/** A call that hangs until the test settles it. */
type HeldCall = { signal: AbortSignal; report: Report; settle: () => void };

type TurnScript = (input: TrustedInput) => unknown;

/** Where a crash child dies: at the nth event its feed consumer logged, around its nth call, or after the nth command it sent has returned. */
type CrashPoint = { event?: number; call?: number; stored?: boolean; command?: number };

/** What a crash child does: the gate answers, the stage the first task enters at, and the stage the task that continues it enters at. */
type CrashRun = { words: string[]; stage: string | null; again: string | null };

/** One line the client prints with --json: a snapshot, an event or a refusal. */
type PrintedLine = Partial<Snapshot & TaskEvent & FaultData>;

/** One drawn decision of a generated engine run. */
type Choice = { move: string; yes: boolean; pick: number; text: string };

type Script = { window: ContextWindow | undefined; unattended: boolean; judge: string; cancelAt: number | null; failAt: number | null; choices: Choice[] };

/** An entry of to as it is drawn: the line stands beside its condition until it is written. */
type DrawnEdge = { stage: string; when: string; says?: string };

type StageSpec = {
  worker: string;
  prompt: string;
  /** Whether the prompt is kept in a file under stages/. */
  filed: boolean;
  inputs: string | undefined;
  outputs: string | undefined;
  before: string | undefined;
  after: string | undefined;
  contextWindow: "own" | undefined;
  folder: "own" | undefined;
  unattended: boolean | undefined;
  wait: string | undefined;
  who: string | undefined;
  gates: { prompt: string; when: string | undefined; outputs: string }[];
  to: string | DrawnEdge[];
};

type WorkerSpec = { description: string | undefined; model: string | null | undefined; body: string };

/** A generated factory inside the profile, before it is written as files. */
type FactorySpec = {
  description: string | undefined;
  repositories: Repository[];
  model: string;
  /** A resource of the tree that belongs to another program, or none. */
  resource: string | null;
  /** What the blueprint says for all inside it. */
  unattended: boolean | undefined;
  workers: Record<string, WorkerSpec>;
  start: EdgesFile;
  stages: Record<string, StageSpec>;
};

/** The files of a factory as data; extra is raw text after factory.yaml, directory one more folder. */
type FactoryFiles = {
  factory: Mapping;
  workers: Record<string, { frontmatter: Mapping; body: string }>;
  /** Prompt files by their path in the factory. */
  prompts: Record<string, string>;
  extra: string;
  directory: string | null;
};

type FlowName = "gated" | "checked";

/** One drawn step of a generated host run. */
type HostOp = {
  op: string;
  flow: FlowName;
  task: number;
  key: number | null;
  word: string;
  gate: string;
  by: string | undefined;
  note: string | undefined;
  /** For start: enter at the stage the flow pauses in, at its first stage, or at one it lacks. */
  stage: "pause" | "first" | "nowhere" | undefined;
  /** For start: continue the newest task after ending it, any task, or one the home lacks. */
  from: "newest" | "task" | "absent" | undefined;
  authority: "human" | "other" | "none" | "earlier";
  reopen: boolean;
  cursor: number;
};

/** What the host model holds of one task. Each event is its type and the data it must carry. */
type ModelTask = {
  id: string;
  flow: FlowName;
  /** The first task of the chain this one continues, and the task it continues. */
  chain: string;
  from: ModelTask | null;
  status: Status;
  stage: string;
  visit: number;
  /** How many events the task had when it ended. */
  end: number | null;
  gate: string | null;
  output: string | null;
  events: [string, JsonObject][];
};

type Verdict =
  | { refusal: FaultCode; task?: undefined; repeat?: undefined }
  | { refusal?: undefined; task: ModelTask | null; repeat: boolean };

/** A stage and a blueprint of factory.yaml as data a test may change into anything. */
type StageData = {
  [field: string]: unknown;
  to?: EdgesFile;
  gates?: Record<string, Record<string, unknown>>;
};

type BlueprintData = {
  [field: string]: unknown;
  start: { to?: EdgesFile };
  stages: Record<string, StageData>;
};

/** One drawn stage of a generated blueprint with scopes: a leaf when kids is null, else a scope stage. */
type ScopeShape = {
  /** Whether a leaf keeps a context window of its own. */
  own: boolean;
  /** Whether a leaf works in a folder of its own. */
  folder: boolean;
  /** Whether a function waits in place of the worker of a leaf; it then has none of the two above. */
  wait: boolean;
  /** What a leaf or a scope says of unattended, null when it says nothing. */
  alone: boolean | null;
  worker: number;
  /** 0 no gate, 1 a gate, 2 a gate with a condition. */
  gate: number;
  /** Which earlier stage of the scope the word redo leads back to. */
  back: number;
  /** 0 one start edge, 1 one with a condition, 2 two with conditions. */
  start: number;
  kids: ScopeShape[] | null;
};

/** What a generated blueprint says of one stage, kept apart from the compiled plan. */
type Placed = { parent: string | null; worker: string; own: boolean; folder: boolean; wait: boolean; alone: boolean; nested: boolean; depth: number };

/** One drawn run over a generated blueprint: the gate answers, the judge's bias, where to enter and stop, where to reopen. */
type ScopeRun = {
  root: Pick<ScopeShape, "start" | "alone"> & { kids: ScopeShape[] };
  words: string[];
  bias: number;
  entry: number | null;
  until: number | null;
  cut: number;
};

/** A task that ended before the one under test: how it ended, and the request and answers that led there. */
type PastTask = {
  status: Status;
  flow: "gated" | "checked" | "renamed";
  request?: string;
  answers?: [text: string, note: string | null][];
};

/** What the last task of a chain begins with, given the IDs of the tasks before it, and what its first call receives. */
type InheritedCase = {
  name: string;
  past: PastTask[];
  flow: PastTask["flow"];
  inherited: (ids: string[]) => unknown;
  previous: string | null;
  answers: unknown;
};

/** One drawn chain of stages for the crash runs, and where its two tasks enter. */
type DrawnChain = {
  space: boolean;
  stages: { child: boolean; extension: string | null }[];
  back: number;
  words: "redo"[];
  stage: number | null;
  again: number | null;
};

/** A call of a function of the host that stays open until the test settles or rejects it. */
type OpenCall = {
  /** The function that was called: turn, workspace, or the name of a step or a wait. */
  name: string;
  input: TrustedInput & JsonObject;
  signal: AbortSignal;
  report: Report;
  settle: (value: unknown) => void;
  reject: (error: unknown) => void;
};
