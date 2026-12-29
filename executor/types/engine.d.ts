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

type Phase = "workspace" | "work" | "check" | "gate" | "edge";

type Answer = { text: string; note: string | null };

type StageResult = { visit: number; text: string; answers: Record<string, Answer> };

type OpenGate = { id: string; name: string; prompt: string; outputs: string };

type TaskState = {
  id: string;
  status: Status;
  request: string;
  dir: string | null;
  /** Effects issued so far; the next effect ID is derived from it. */
  effects: number;
  visit: number;
  /** Stage of the current visit, null while the task is still at start. */
  stage: string | null;
  phase: Phase;
  /** Position in the gates or edges of the current stage. */
  index: number;
  /** The one outstanding effect, null while waiting or finished. */
  effect: string | null;
  /** Work text that still awaits its check. */
  text: string | null;
  /** Stage of the last finished visit. */
  last: string | null;
  results: Record<string, StageResult>;
  gate: OpenGate | null;
  output: string | null;
  error: FaultData | null;
};

type CallOutcome = { effect: string; dir?: string; text?: string; yes?: boolean; ok?: boolean; reason?: string };

type EngineInput =
  | { type: "started"; id: string; data: { factory: string; request: string; by: string | null } }
  | { type: "prepared" | "returned"; data: CallOutcome }
  | { type: "failed"; data: { effect: string; error: FaultData } }
  | { type: "gate.answered"; data: { gate: string; text: unknown; note: string | null; by: string | null } }
  | { type: "cancelled"; data: { by: string | null } };

type EngineRecord = { type: string; data: Record<string, unknown> };

type CallContext = { effect: string; stage: string; visit: number };

type WorkspaceRequest = CallContext & { kind: "workspace" };

type CheckRequest = CallContext & { kind: "check"; check: string; text: string };

type TurnRequest = CallContext & {
  kind: "work" | "judge";
  worker: string;
  session: string;
  prompt: string;
  previous: string | null;
  answers: Record<string, Answer>;
  inputs?: string;
  outputs?: string;
};

type WorkRequest = WorkspaceRequest | CheckRequest | TurnRequest;

type Run = { plan: Plan; state: TaskState; records: EngineRecord[] };

type Step = { state: TaskState; records: EngineRecord[]; request: WorkRequest | null };
