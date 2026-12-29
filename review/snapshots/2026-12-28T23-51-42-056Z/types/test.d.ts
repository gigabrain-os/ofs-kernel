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
