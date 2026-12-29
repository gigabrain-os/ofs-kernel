type TreeKind = "file" | "directory" | "absent";

type Mapping = Record<string, unknown>;

type WorkerFile = { frontmatter: Mapping; body: string };

type SchemaName = "factory" | "worker";

type SchemaCheck = import("ajv").ValidateFunction;

type SchemaValidator = (name: SchemaName, value: Mapping, label: string) => void;

/** What the factory schema guarantees of the fields this profile reads. The fields the profile refuses are left out. */
type DeclaredFactory = {
  repositories: Repository[];
  workerDefaults: { model: string };
  blueprint?: { worker: string; start: { to: EdgesFile }; stages: Record<string, DeclaredStage> };
};

type EdgesFile = string | { stage: string; when: string }[];

type DeclaredGate = { prompt: string; when?: string; outputs: string };

type DeclaredStage = {
  worker: string;
  prompt: string | { file: string };
  inputs?: string;
  outputs?: string;
  gates?: Record<string, DeclaredGate>;
  to: EdgesFile;
  "x-ref"?: unknown;
};

/** A stage as the plan holds it, before a prompt kept in a file is read. */
type StageFile = Omit<Stage, "prompt"> & { prompt: string | { file: string } };

/** The part of factory.yaml this profile supports. */
type FactoryFile = {
  repositories: Repository[];
  workerDefaults: { model: string };
  blueprint: { worker: string; start: Edge[]; stages: Record<string, StageFile> };
};
