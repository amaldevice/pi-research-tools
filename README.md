# pi-research-tools

Academic research tools for [pi](https://github.com/earendil-works/pi-coding-agent), with a standalone CLI.

## Tool surface

`research_tools` is the only research tool declared to the model. It is a pointer: call it to list
what is currently registered. The seven tools below stay registered and callable from codemode
scripts; their declarations — and pi-web-access's — are left out of main-context requests by the
pointer's `prepareLoadout` hook.

| Tool | What it answers |
|---|---|
| `academic_search` | Fan-out over six Providers (arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA, IEEE) with a per-field Paper merge and explicit Partial failure. |
| `paper_detail` | Resolve a DOI, arXiv id, GARUDA id/URL, or paper URL into one full Paper. |
| `download_paper` | arXiv PDF into `~/Downloads/arxiv/`. |
| `cite` | A DOI formatted in APA, IEEE, Vancouver, Chicago, Harvard, BibTeX, RIS, or CSL-JSON. |
| `snowball` | One hop backward through Crossref references and forward through OpenAlex citations. |
| `alpha_search` | alphaXiv search outside the fan-out, in five selectable modes. |
| `hf_search` | HuggingFace models, datasets, and spaces. |
| `research_tools` | The pointer itself. Parameters `{}`, text content, no Payload. |

Every data tool except `download_paper` returns two channels: `content` is the Rendering the model
reads, `structuredContent` is the Payload a codemode script reads. `details` is the TUI channel.

## CLI

The same seven tools without a pi runtime:

```bash
pi-research search "retrieval augmented generation" --num-results 5
pi-research cite 10.1145/3368089.3409742 --format apa --json
pi-research hf Qwen3 --type model
```

`pi-research --help` lists every subcommand and flag. `--json` prints the Payload instead of the
Rendering. Results go to stdout, errors to stderr. Exit codes: `0` success, `1` tool or runtime
error, `2` usage error.

## Configuration

Every Provider works keyless. Optional environment variables raise limits:

- `CROSSREF_MAILTO` — your email; moves Crossref into its polite pool.
- `OPENALEX_API_KEY` — free key; raises the daily budget and request rate.
- `HF_TOKEN` — sent to HuggingFace when present; public search works without it.

Renamed pi-web-access tools stay hidden: the pointer reads its config file, including
`PI_CODING_AGENT_DIR` and `XDG_CONFIG_HOME` locations.

## Install

Requires Node 22 or newer for the CLI. Pi brings its own runtime.

### In pi

```bash
pi install git:github.com/amaldevice/pi-research-tools        # personal, all projects
pi install git:github.com/amaldevice/pi-research-tools -l     # this project only
pi install git:github.com/amaldevice/pi-research-tools@v0.1.0 # pinned release
pi -e git:github.com/amaldevice/pi-research-tools             # try once, no install
```

Check with `pi list`. Update with `pi update --extensions`; remove with
`pi remove git:github.com/amaldevice/pi-research-tools`. Once published to npm, `pi install npm:pi-research-tools`
works the same way. In [oh-my-pi](https://github.com/can1357/oh-my-pi), load the same package
directory with `omp -e <path>` or list it under `extensions` in `~/.omp/agent/config.yml`.

### CLI (any agent with a shell tool)

```bash
# From the release tarball
npm install -g https://github.com/amaldevice/pi-research-tools/releases/download/v0.1.0/pi-research-tools-0.1.0.tgz

# From npm, once published
npm install -g pi-research-tools

# From a clone
git clone https://github.com/amaldevice/pi-research-tools && cd pi-research-tools
npm ci && npm run build && npm link
```

Check with `pi-research --help`. The npm and tarball installs ship a bundled `dist/cli.mjs`; a clone
without `npm run build` runs the TypeScript sources instead.

### Skill for Claude Code, Codex, Kiro and other agents

Agents learn the CLI from `skills/pi-research/SKILL.md`, an [Agent Skills](https://agentskills.io)
file. Copy the folder to the directory your agent reads:

| Agent | Personal | Project |
|---|---|---|
| Claude Code | `~/.claude/skills/pi-research/` | `.claude/skills/pi-research/` |
| Codex | `~/.agents/skills/pi-research/` | `.agents/skills/pi-research/` |
| Kiro | `~/.kiro/skills/pi-research/` (CLI 3.7.1+ also reads `~/.agents/skills/`) | `.kiro/skills/pi-research/` |

```bash
SKILL="$(npm root -g)/pi-research-tools/skills/pi-research"
mkdir -p ~/.agents/skills && cp -R "$SKILL" ~/.agents/skills/
```

Inside a clone of this repository, `.agents/skills/` and `.claude/skills/` already link to the skill.
Pi needs no skill: the tools are registered directly.

## Verify

`npm test` runs the offline suite. Every `fetch` is stubbed, so it consumes no provider quota.

`npm run smoke` is the manual live check: it calls each of the six `academic_search` Providers once
with a fixed query and exits non-zero on any failure. It stays out of `npm test` because the arXiv
throttle and OpenAlex's daily budget make repeated automated runs a violation, not a test.

## Development checks

`npm run check` runs the full offline gate:

- `oxlint` and type-aware `oxlint` (using `tsrs`)
- `oxfmt --check`
- `tsrs --noEmit` and stable TypeScript 7 `tsc --noEmit`
- `vitest run`

Use `npm run fmt` to write formatting, `npm run lint` for linting alone, and `npm run typecheck` for
the Rust typecheck. `npm run typecheck:tsc` runs the stable TypeScript compiler as a cross-check.

## Reference

Pointers for agents. Each line names the material and the branch that reaches it.

- **Paper, Payload, Rendering** — record fields and the three output channels: `docs/tool-contracts.md`,
  `docs/adr/0001-tool-output-contract.md`. Reach when changing parameters, output schemas, or rendering.
- **Fan-out, Partial failure** — provider precedence, throttle, timeouts, retry, and `isError`:
  `docs/adr/0002-fanout-policy.md`, `docs/adr/0003-paper-detail-merge.md`, `src/search.ts`,
  `src/fanout.ts`, `src/providers/registry.ts`. Reach when changing search or detail behaviour.
- **Snowball** — the Crossref/OpenAlex split and the DOI gap: `docs/research/crossref-scope.md`,
  `src/tools/snowball.ts`.
- **Provider, alphaXiv, HuggingFace** — keyless endpoints and why two stay outside the fan-out:
  `docs/research/alphaxiv-integration.md`, `src/providers/`. Reach when adding or changing a Provider.
- **Tool surface** — pointer, hiding, and the config reader: `src/tools/research-tools.ts`.
- **CLI** — parsing and output policy: `src/cli.ts`, `src/cli-main.ts`, `bin/pi-research.mjs`;
  flag list from `pi-research --help`.
- **Vocabulary** — terms and their avoid-lists: `GLOSSARY.md`. Reach before naming a field or tool.
