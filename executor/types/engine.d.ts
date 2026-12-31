type FaultCode =
  | "invalid"
  | "unsupported"
  | "unbound"
  | "forbidden"
  | "conflict"
  | "missing"
  | "answer"
  | "limit"
  | "timeout"
  | "uncertain"
  | "check"
  | "worker";

type Fault = Error & { code: FaultCode; next: string; path?: string };

type FaultData = { code: FaultCode; message: string; next: string };

type Status = "running" | "waiting" | "completed" | "failed" | "cancelled";

type Phase = "workspace" | "before" | "work" | "check" | "gate" | "edge";

type Answer = { text: string; note: string | null };

type StageResult = { visit: number; text: string; answers: Record<string, Answer> };

type OpenGate = { id: string; name: string; prompt: string; outputs: string };

type ContextWindow = "worker" | "stage";

type TaskState = {
  id: string;
  /** The first task of the chain this one continues, itself when it continues none. */
  chain: string;
  /** What the sessions of the chain stand for: a worker, or a stage in one begun before workers shared them. */
  contextWindow: ContextWindow;
  /** The task this one continues and the directory recorded for it. */
  from: { task: string; dir: string | null } | null;
  /** The stage the start command named to enter at. */
  entry: string | null;
  /** The stage the start command named to stop at, once it is done. */
  until: string | null;
  /** What the start command said the workspace needs. */
  workspace: JsonObject | null;
  status: Status;
  /** Whether a person holds the task: it keeps its place and has no request until resumed. */
  paused: boolean;
  request: string;
  dir: string | null;
  /** Effects issued so far; the next effect ID is derived from it. */
  effects: number;
  visit: number;
  /** Stage of the current visit, null while the task is still at start. */
  stage: string | null;
  /** Whether the task is at the start of the scope stage named by stage, before any visit of it. */
  opening: boolean;
  phase: Phase;
  /** Position in the gates or edges of the current stage. */
  index: number;
  /** The one outstanding effect, null while waiting or finished. */
  effect: string | null;
  /** What the last call of this visit returned for the next: the turn, or the check of its work. */
  text: string | null;
  /** Stage of the last finished visit. */
  last: string | null;
  results: Record<string, StageResult>;
  gate: OpenGate | null;
  output: string | null;
  error: FaultData | null;
};

type CallOutcome = { effect: string; dir?: string; text?: string; yes?: boolean; ok?: boolean; reason?: string };

/** What a task that continues another begins with, as its started event records it. */
type Inherited = Pick<TaskState, "chain" | "last" | "dir" | "results">;

type Started = {
  type: "started";
  id: string;
  data: {
    factory: string;
    request: string;
    by: string | null;
    stage?: string | null;
    from?: string | null;
    until?: string | null;
    workspace?: JsonObject | null;
    inherited?: Inherited | null;
    contextWindow?: ContextWindow;
    plan?: string;
  };
};

type Hold =
  | { type: "paused"; data: { by: string | null } }
  | { type: "resumed"; data: { by: string | null } };

type EngineInput =
  | Started
  | { type: "annotated"; data: { type: string; data: JsonObject; by: string | null } }
  | { type: "prepared" | "returned"; data: CallOutcome }
  | { type: "failed"; data: { effect: string; error: FaultData } }
  | { type: "gate.answered"; data: { gate: string; text: unknown; note: string | null; by: string | null } }
  | { type: "cancelled"; data: { by: string | null } }
  | Hold;

type EngineRecord = { type: string; data: Record<string, unknown> };

type CallContext = { effect: string; stage: string; visit: number };

type WorkspaceRequest = CallContext & { kind: "workspace" };

type CheckRequest = CallContext & { kind: "check"; check: string; text: string };

/** What the last finished visit left for a call. */
type Preceding = { previous: string | null; answers: Record<string, Answer> };

type BeforeRequest = CallContext & Preceding & { kind: "before"; before: string };

type TurnRequest = CallContext & Preceding & {
  kind: "work" | "judge";
  worker: string;
  session: string;
  prompt: string;
  inputs?: string;
  outputs?: string;
  /** The text of the step before the worker, for work of a stage that names one. */
  prepared?: string;
};

type WorkRequest = WorkspaceRequest | CheckRequest | BeforeRequest | TurnRequest;

type Run = { plan: Plan; state: TaskState; records: EngineRecord[] };

type Step = { state: TaskState; records: EngineRecord[]; request: WorkRequest | null };
