type TreeKind = "file" | "directory" | "absent";

type Mapping = Record<string, unknown>;

type WorkerFile = { frontmatter: Mapping; body: string };

type SchemaName = "factory" | "worker";

type SchemaCheck = import("ajv").ValidateFunction;

type SchemaValidator = (name: SchemaName, value: Mapping, label: string) => void;

/** The part of factory.yaml this profile supports, read field by field. */
type FactoryFile = {
  repositories: Repository[];
  workerDefaults: { model: string };
  blueprint: { worker: string; start: { to: EdgesFile }; stages: Record<string, StageFile> };
};

type EdgesFile = string | { stage: string; when: string }[];

type GateFile = { prompt: string; when: string | null; outputs: string };

type StageFile = {
  worker: string;
  prompt: string;
  inputs: string | null;
  outputs: string | null;
  check: string | null;
  gates: Record<string, GateFile>;
  to: EdgesFile;
};
