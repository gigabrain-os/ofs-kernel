type Edge = { stage: string; when: string | null };

type Gate = { name: string; prompt: string; when: string | null; outputs: string };

type Stage = {
  worker: string;
  prompt: string;
  inputs: string | null;
  outputs: string | null;
  check: string | null;
  gates: Gate[];
  to: Edge[];
};

type Plan = { worker: string; start: Edge[]; stages: Record<string, Stage>; workspace: boolean };

type Repository = { owner: string; name: string };

type WorkerBinding = { system: string; model: string };

type Compiled = { plan: Plan; workers: Record<string, WorkerBinding>; repositories: Repository[] };
