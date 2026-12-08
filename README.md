# pi-research-tools

Academic paper research for coding agents. Searches arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA and IEEE in one call, resolves a DOI or arXiv id into one record, and formats citations. It ships as a [pi](https://github.com/earendil-works/pi) extension and as a `pi-research` CLI that any agent with a shell tool can run.

## Install

Pick the row that matches your agent.

| You use | Install |
|---|---|
| pi | `pi install git:github.com/amaldevice/pi-research-tools` |
| oh-my-pi (omp) | clone the repo, then `omp -e <path-to-clone>` |
| Claude Code, Codex, Kiro, any shell-capable agent | CLI, then the skill (below) |

### pi

```bash
pi install git:github.com/amaldevice/pi-research-tools        # all projects
pi install git:github.com/amaldevice/pi-research-tools -l     # this project only
pi install git:github.com/amaldevice/pi-research-tools@v0.1.0 # pin a release tag
pi -e git:github.com/amaldevice/pi-research-tools             # one session, nothing saved
```

`pi list` shows the install. `pi update --extensions` updates it. `pi remove git:github.com/amaldevice/pi-research-tools` removes it.

### CLI

Needs Node 22 or newer.

```bash
npm install -g https://github.com/amaldevice/pi-research-tools/releases/latest/download/pi-research-tools.tgz
pi-research --help
```

Build from a clone instead: `git clone` the repo, then `npm ci && npm run build && npm link`.

### Skill

The skill, `skills/pi-research/SKILL.md`, teaches an agent when and how to call `pi-research`. Copy its folder to where your agent reads skills:

| Agent | Personal | Project |
|---|---|---|
| Claude Code | `~/.claude/skills/pi-research/` | `.claude/skills/pi-research/` |
| Codex | `~/.agents/skills/pi-research/` | `.agents/skills/pi-research/` |
| Kiro | `~/.kiro/skills/pi-research/`, or `~/.agents/skills/` on CLI 3.7.1+ | `.kiro/skills/pi-research/` |

```bash
mkdir -p ~/.agents/skills
cp -R "$(npm root -g)/pi-research-tools/skills/pi-research" ~/.agents/skills/
```

pi and omp register the tools directly and need no skill.

## Use

```bash
pi-research search "retrieval augmented generation" --num-results 5
pi-research cite 10.1145/3368089.3409742 --format apa
pi-research hf Qwen3 --type model
```

`pi-research --help` lists every subcommand and flag. Add `--json` for the Payload. Results go to stdout and errors to stderr. Exit codes: `0` success, `1` tool or runtime error, `2` usage error.

## Tools

| Tool | What it answers |
|---|---|
| `academic_search` | Fan-out over six Providers with a per-field Paper merge and explicit Partial failure. |
| `paper_detail` | A DOI, arXiv id, GARUDA id or URL, or paper URL resolved into one full Paper. |
| `download_paper` | An arXiv PDF saved to `~/Downloads/arxiv/`. |
| `cite` | A DOI formatted as APA, IEEE, Vancouver, Chicago, Harvard, BibTeX, RIS, or CSL-JSON. |
| `snowball` | One hop backward through Crossref references and forward through OpenAlex citations. |
| `alpha_search` | alphaXiv search, outside the fan-out, in five modes. |
| `hf_search` | HuggingFace models, datasets, and spaces. |
| `research_tools` | A pointer that lists the tools above. |

Every data tool except `download_paper` returns a Rendering in `content` (what the model reads) and a Payload in `structuredContent` (what a script reads). `details` feeds the pi TUI.

The CLI exposes the first seven tools. In pi with codemode, `research_tools` is the only research tool declared to the model; the other seven stay callable from codemode scripts as `tools.<name>()`. Without codemode nothing calls the hiding hook, so pi and omp declare all eight directly.

## Configuration

Every Provider works without keys. These environment variables raise limits:

- `CROSSREF_MAILTO`: your email; moves Crossref into its polite pool.
- `OPENALEX_API_KEY`: a free key; raises the daily budget and request rate.
- `HF_TOKEN`: sent to HuggingFace when set.

## Develop

`npm run check` is the full offline gate: lint, format, two typechecks, tests. Every `fetch` in the tests is stubbed, so the suite uses no provider quota.

`npm run smoke` is the live check, one call to each of the six `academic_search` Providers. Run it by hand only: arXiv's throttle and OpenAlex's daily budget make repeated automated runs a violation.

Release steps for maintainers: `docs/releasing.md`.

## Reference

Each line names the material and the branch that reaches it.

- **Paper, Payload, Rendering**: `docs/tool-contracts.md`, `docs/adr/0001-tool-output-contract.md`. Reach when changing parameters, output schemas, or rendering.
- **Fan-out, Partial failure**: `docs/adr/0002-fanout-policy.md`, `docs/adr/0003-paper-detail-merge.md`, `src/search.ts`, `src/providers/registry.ts`. Reach when changing search or detail behaviour.
- **Snowball**: `docs/research/crossref-scope.md`, `src/tools/snowball.ts`. Reach for the Crossref/OpenAlex split and the DOI gap.
- **Provider, alphaXiv, HuggingFace**: `docs/research/alphaxiv-integration.md`, `src/providers/`. Reach when adding or changing a Provider.
- **Tool surface**: `src/tools/research-tools.ts`. Reach for the pointer, the hiding hook, and the pi-web-access config reader.
- **CLI and bundle**: `src/cli.ts`, `bin/pi-research.mjs`, `scripts/build-cli.mjs`. Reach when changing parsing, output policy, or what the bundle contains.
- **Agent skill**: `skills/pi-research/SKILL.md`. Reach when the CLI's flags or failure modes change.
- **Vocabulary**: `GLOSSARY.md`. Reach before naming a field or tool.
