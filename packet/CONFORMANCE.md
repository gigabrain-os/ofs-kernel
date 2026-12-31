# Where each part of the specification is implemented

Open Factory Spec 0.2.0 at commit 131a6e04ef01c287967a0470a55a9cf48b05b907 (upstream/SPEC.md). "Executor" is this program, for the files it inspects: factory.yaml, every worker under workers/ and the prompt files the blueprint names. "Outside" is a program built on its API; the executor does not open those files, and whoever uses them validates them. "Refused" means a factory that uses it does not start and is told why.

| Section | What | Where |
|---|---|---|
| 1 | Version, x- extensions | Executor. Unknown x- keys are refused where the executor itself reads; x-ofs is the one it defines, for a step before the worker, one after it, a context window and a folder of a leaf's own, and the line an edge is taken with. Inside a worker setting it hands on, they reach turn as written. |
| 2, 3 | Layout, identity by path, file formats | Executor, for the files it inspects. |
| 4 | Inheritance of worker settings | Executor resolves and pins, as PROFILE.md narrows it. |
| 4 | Enforcing a setting | Outside: the turn function, which declares the kinds it enforces. A function that declares hooks takes on every obligation of "Hook sources and enforcement", denial when nobody can answer included. Not declared means refused. |
| 4 | Skills precedence | Outside (the turn function). |
| 4.1 | Shared components: extends, references ALIAS/NAME, imports, exports, settings blocks | extends, and ALIAS/NAME where OFS defines it (worker, runner, model router), are refused where written in an inspected file. imports/ is not opened and its presence is not a refusal: what it would add to the factory is outside, for a resolver that hands the executor an expanded local tree. |
| 5.1 | factory.yaml | Executor, as PROFILE.md lists. agentDefaults, codeForges, cloudProviders, integrations, scorerDefaults: refused. |
| 5.2 | Workers | Executor. spawnableBy beside a blueprint is invalid by OFS; a factory without a blueprint is unsupported here. |
| 5.3 | Blueprint | Executor: the root scope and inline nested scopes. Worker containment is read along each path of scopes, so sibling scopes are judged apart. A stage of the scope's own worker runs in that worker's session, unless the leaf opts out by the extension. inputs, outputs and a step before or after the worker on a scope stage: refused. Imported scopes: refused, for a resolver outside. A condition whose edge names a line is compared and not judged. Gate answers in prose: refused. |
| 5.4 | Automations | Outside. One that targets a stage starts a task with stage. One that targets a worker, and per-run overrides, have no counterpart in this API. |
| 5.5 | Runners | Outside. The executor checks only that a named runner file is there. |
| 5.6 | Webhooks | Outside. |
| 5.7 | Scorers | Outside. They read tasks through read and watch. |
| 5.8 | Benchmarks | Outside. |

A release of the executor names the commit above. When upstream moves, this table and PROFILE.md are read against the change before the commit is raised.
