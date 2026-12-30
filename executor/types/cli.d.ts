/** What an operator's launcher wires: the trusted functions of open(), without home and human. */
type Wiring = Pick<HostOptions, "turn" | "checks" | "workspace" | "limits">;

type CliFlags = {
  home?: string;
  json?: boolean;
  key?: string;
  by?: string;
  gate?: string;
  note?: string;
  after?: string;
  follow?: boolean;
};

type CliContext = { api: Api; human: object; name: string; flags: CliFlags; args: string[]; wired: boolean };
