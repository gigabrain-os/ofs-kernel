type TreeKind = "file" | "directory" | "absent";

type Mapping = Record<string, unknown>;

type WorkerFile = { frontmatter: Mapping; body: string };

type SchemaName = "factory" | "worker";

type SchemaCheck = import("ajv").ValidateFunction;

type SchemaValidator = (name: SchemaName, value: Mapping, label: string) => void;

/** What the factory schema guarantees of the fields this profile reads. The fields the profile refuses are left out. */
type DeclaredFactory = DeclaredSettings & {
  repositories: Repository[];
  workerDefaults: DeclaredSettings;
  blueprint?: DeclaredScope & { worker: string };
};

type DeclaredHarness = JsonObject & { type?: string | null; model?: string | null; reasoningLevel?: string | null; auth?: JsonObject | null };

/** A repository named by a hook source or by requiredRepos. */
type DeclaredRepository = Repository & { codeForge?: string };

/** The one rule of inheritance: the first level that declares a value, null counting as omitted, or what stands for none. */
type Inherit = <T>(none: T, ...levels: (T | null | undefined)[]) => T;

/** The settings one level may declare: the root, workerDefaults or a worker. The schema has checked their types. */
type DeclaredSettings = {
  model?: string | null;
  harness?: DeclaredHarness;
  runner?: string | null;
  secrets?: string[];
  mcpServers?: Record<string, JsonObject>;
  hooks?: (JsonObject & { repository?: DeclaredRepository })[];
  requiredRepos?: DeclaredRepository[];
  networkPolicy?: JsonObject | null;
};

type DeclaredScope = {
  start: { to: EdgesFile };
  stages: Record<string, DeclaredStage>;
  [extension: `x-${string}`]: unknown;
};

/** What an extension may hold: each field with the values it takes. */
type Extension = Record<string, (value: unknown) => boolean>;

type Extended = Pick<Stage, "before" | "after" | "contextWindow" | "folder" | "wait" | "who"> & { unattended?: boolean };

type EdgesFile = string | { stage: string; when: string; [extension: `x-${string}`]: unknown }[];

type DeclaredGate = { prompt: string; when?: string; outputs: string };

type DeclaredStage = {
  worker: string;
  prompt?: string | { file: string };
  start?: { to: EdgesFile };
  stages?: Record<string, DeclaredStage>;
  inputs?: string;
  outputs?: string;
  gates?: Record<string, DeclaredGate>;
  to: EdgesFile;
  [extension: `x-${string}`]: unknown;
};

/** A stage as the plan holds it, before a prompt kept in a file is read and its scope is named. */
type StageFile = Omit<Stage, "prompt" | "scope"> & { prompt?: string | { file: string }; stages?: Record<string, StageFile> };

/** A scope as a factory writes it: the blueprint, or a scope stage. */
type ScopeFile = { start: Edge[]; stages: Record<string, StageFile> };

/** The part of factory.yaml this profile supports. */
type FactoryFile = DeclaredSettings & {
  repositories: Repository[];
  workerDefaults: DeclaredSettings;
  blueprint: ScopeFile & { worker: string };
};
