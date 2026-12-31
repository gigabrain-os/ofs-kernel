/** says is the line the edge is taken with, absent when a judge decides. */
type Edge = { stage: string; when: string | null; says?: string };

type Gate = { name: string; prompt: string; when: string | null; outputs: string };

/** A leaf has a prompt. A scope stage has the edges of its own start in its place. */
type Stage = {
  worker: string;
  prompt?: string;
  inputs: string | null;
  outputs: string | null;
  /** The steps before and after the worker, each absent when the leaf names none. */
  before?: string;
  after?: string;
  /** Set on a leaf that keeps a session of its own. */
  contextWindow?: "own";
  /** Set on a leaf that works in a directory of its own, which gives it a session of its own too. */
  folder?: "own";
  /** Set on a leaf while whose turn nobody is there, as the file says. */
  unattended?: true;
  /** The function a leaf that waits is called by in place of its worker, and on whom it waits. */
  wait?: string;
  who?: string;
  gates: Gate[];
  to: Edge[];
  start?: Edge[];
  /** The scope stage directly around this stage, absent directly inside the root. */
  scope?: string;
};

type Plan = { worker: string; start: Edge[]; stages: Record<string, Stage>; workspace: boolean };

type Repository = { owner: string; name: string };

/** A harness as a factory wrote it, whole: reasoningLevel and auth are null when absent. */
type Harness = JsonObject & { type: string; model: string; reasoningLevel: string | null; auth: JsonObject | null };

/** The effective settings of a worker, after inheritance. The executor gives them no meaning. */
type Settings = {
  harness: Harness | null;
  runner: string | null;
  secrets: string[];
  mcpServers: Record<string, JsonObject>;
  hooks: JsonObject[];
  networkPolicy: JsonObject | null;
};

type WorkerBinding = { system: string; model: string; settings: Settings };

type Compiled = { plan: Plan; workers: Record<string, WorkerBinding>; repositories: Repository[] };
