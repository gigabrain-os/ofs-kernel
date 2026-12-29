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
  signal: AbortSignal;
  report: Report;
};

type TurnScript = (input: TrustedInput) => unknown;

type CrashPoint = { seq?: number; call?: number; stored?: boolean };

/** One line the client prints with --json: a snapshot, an event or a refusal. */
type PrintedLine = Partial<Snapshot & TaskEvent & FaultData>;

/** One drawn decision of a generated engine run. */
type Choice = { move: string; yes: boolean; ok: boolean; pick: number; text: string };

type Script = { judge: string; cancelAt: number | null; failAt: number | null; choices: Choice[] };

type StageSpec = {
  worker: string;
  prompt: string;
  /** Whether the prompt is kept in a file under stages/. */
  filed: boolean;
  inputs: string | undefined;
  outputs: string | undefined;
  check: string | undefined;
  gates: { prompt: string; when: string | undefined; outputs: string }[];
  to: EdgesFile;
};

type WorkerSpec = { description: string | undefined; model: string | null | undefined; body: string };

/** A generated factory inside the profile, before it is written as files. */
type FactorySpec = {
  description: string | undefined;
  repositories: Repository[];
  model: string;
  /** A resource of the tree that belongs to another program, or none. */
  resource: string | null;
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
  authority: "human" | "other" | "none" | "earlier";
  reopen: boolean;
  cursor: number;
};

/** What the host model holds of one task. Each event is its type and the data it must carry. */
type ModelTask = {
  id: string;
  flow: FlowName;
  status: Status;
  visit: number;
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
