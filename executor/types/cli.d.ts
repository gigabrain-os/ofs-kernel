/** What an operator's launcher wires: the trusted functions of open(), without home and human. */
type Wiring = Pick<HostOptions, "turn" | "before" | "after" | "wait" | "workspace" | "limits">;

// A kernel its launcher has opened with this `human`, and closes after the command.
type Lent = { kernel: Api; human: object };

type CliFlags = {
  home?: string;
  json?: boolean;
  key?: string;
  by?: string;
  gate?: string;
  note?: string;
  after?: string;
  from?: string;
  stage?: string;
  unattended?: boolean;
  follow?: boolean;
};

type CliContext = { api: Api; human: object; name: string; flags: CliFlags; args: string[]; wired: boolean };
