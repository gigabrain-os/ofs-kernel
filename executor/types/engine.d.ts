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
  | "worker";

type Fault = Error & { code: FaultCode; next: string; path?: string };

type FaultData = { code: FaultCode; message: string; next: string };

type Status = "running" | "waiting" | "completed" | "failed" | "cancelled";

type Phase = "workspace" | "before" | "work" | "after" | "wait" | "gate" | "edge";

type Answer = { text: string; note: string | null };

/** added is what the step after the worker returned, absent when the stage has none. */
type StageResult = { visit: number; text: string; added?: string; answers: Record<string, Answer> };

/** One way out of a stage that waits: the word a person says for it, where it leads and its condition as written. */
type Way = { answer: string; to: string; when: string | null };

/** A question as the turn returned it: the host knows the sentence and hands on the rest. */
type Question = JsonObject & { question: string };

/** A question of this visit, or the prompt of a stage that waits, and what a person answered. */
type Asked = { question: string; text: string; note: string | null };

/** What a call or a gate waits for. gate is the ID a person answers under, absent at a gate, which has its own, and where nobody can. */
type Waits = { for: string; who: string | null; says: string; gate?: string; ways?: Way[]; question?: Question };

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
  /** Whether the start command said that nobody is there, for the whole task. */
  unattended: boolean;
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
  /** What the last call of this visit returned for the next: the turn, or the step after it. */
  text: string | null;
  /** Stage of the last finished visit. */
  last: string | null;
  results: Record<string, StageResult>;
  gate: OpenGate | null;
  /** What the task waits for, null while it does not. */
  waits: Waits | null;
  /** What a person answered in this visit before its work was finished. */
  asked: Asked[];
  /** The edge a person chose in place of a stage that waits, until it is taken. */
  way: number | null;
  output: string | null;
  /** What stands beside the output: null while there is none. */
  added: string | null;
  error: FaultData | null;
};

type CallOutcome = { effect: string; dir?: string; text?: string; yes?: boolean; question?: Question };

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
    unattended?: true | null;
    workspace?: JsonObject | null;
    inherited?: Inherited | null;
    contextWindow?: ContextWindow;
    plan?: string;
  };
};

type Hold =
  | { type: "paused"; data: { by: string | null } }
  | { type: "resumed"; data: { by: string | null } };

/** What a running call says of waiting. */
type Waiting =
  | { type: "wait.began"; data: { effect: string; for: string; who: string | null; says: string } }
  | { type: "wait.ended"; data: { effect: string; by: string | null } };

type AnswerData = { gate: string; text: unknown; note: string | null; by: string | null };

type Answered = { type: "gate.answered"; data: AnswerData } | { type: "wait.answered"; data: AnswerData };

type EngineInput =
  | Started
  | { type: "annotated"; data: { type: string; data: JsonObject; by: string | null } }
  | { type: "prepared" | "returned"; data: CallOutcome }
  | { type: "failed"; data: { effect: string; error: FaultData } }
  | Answered
  | Waiting
  | { type: "cancelled"; data: { by: string | null } }
  | Hold;

type EngineRecord = { type: string; data: Record<string, unknown> };

type CallContext = { effect: string; stage: string; visit: number };

type WorkspaceRequest = CallContext & { kind: "workspace" };

/** What the last finished visit left for a call. */
type Preceding = { previous: string | null; added?: string; answers: Record<string, Answer> };

/** A step before or after the worker, or the wait in its place, by its name. The one after gets the text of the turn. */
type StepRequest = CallContext & Preceding & { kind: "before" | "after" | "wait"; name: string; text?: string };

type TurnRequest = CallContext & Preceding & {
  kind: "work" | "judge";
  worker: string;
  session: string;
  prompt: string;
  inputs?: string;
  outputs?: string;
  /** The text of the step before the worker, for work of a stage that names one. */
  prepared?: string;
  /** The questions of this visit and their answers, once there are any. */
  asked?: Asked[];
  /** Set on work while nobody is there. */
  unattended?: true;
};

type WorkRequest = WorkspaceRequest | StepRequest | TurnRequest;

type Run = { plan: Plan; state: TaskState; records: EngineRecord[] };

type Step = { state: TaskState; records: EngineRecord[]; request: WorkRequest | null };
