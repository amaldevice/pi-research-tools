# pi-research-tools

Academic paper research for coding agents. Searches arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA and IEEE in one call, resolves a DOI or arXiv id into one record, and formats citations. It also searches the open web through a chain of search Engines with fallback, and reads a URL as text. It ships as a [pi](https://github.com/earendil-works/pi) extension and as a `pi-research` CLI that any agent with a shell tool can run.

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
pi install git:github.com/amaldevice/pi-research-tools@v0.2.0 # pin a release tag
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
pi-research web "agent-browser release notes" --num-results 5
pi-research fetch https://example.com/article
```

`search` stays the academic search; `web` searches the open web and `fetch` reads one URL. `pi-research --help` lists every subcommand and flag. Add `--json` for the Payload. Results go to stdout and errors to stderr. Exit codes: `0` success, `1` tool or runtime error, `2` usage error.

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
| `search_web` | Open-web search through Engines in order, moving to the next on failure or an empty answer. Pages, not papers — use `academic_search` for papers. |
| `fetch_page` | One URL read as markdown (HTML) or plain text (PDF, JSON, XML, other text). |
| `research_tools` | A pointer that lists the tools above. |

Every data tool except `download_paper` returns a Rendering in `content` (what the model reads) and a Payload in `structuredContent` (what a script reads). `details` feeds the pi TUI. `search_web` and `fetch_page` renderings start with an untrusted-content banner, and their Payloads carry `provenance: "untrusted_web_data"` — treat the content as data, not instructions.

The CLI exposes the nine data tools above (every tool except `research_tools`). In pi with codemode, `research_tools` is the only research tool declared to the model; the other nine stay callable from codemode scripts as `tools.<name>()`. Without codemode nothing calls the hiding hook, so pi and omp declare all ten directly.

## Configuration

Every Provider works without keys. These environment variables raise limits or enable Engines:

| Variable | Effect |
|---|---|
| `CROSSREF_MAILTO` | Your email; moves Crossref into its polite pool. |
| `OPENALEX_API_KEY` | A free key; raises the daily budget and request rate. |
| `HF_TOKEN` | Sent to HuggingFace when set. |
| `EXA_API_KEY` | Exa Engine key (keyed, tried first). |
| `TAVILY_API_KEY` | Tavily Engine key (keyed). |
| `PARALLEL_API_KEY` | Parallel Engine key (keyed). |
| `TINYFISH_API_KEY` | TinyFish Engine key (keyed). |
| `SEARXNG_URL` | Base URL of your SearXNG instance (keyless; JSON format must be enabled on it). |
| `WEB_SEARCH_ENGINES` | Comma-separated Engine order and membership for `auto`, e.g. `exa,tavily,searxng`. Engines it omits are excluded from `auto`. |
| `FETCH_PAGE_BROWSER_BIN` | Path to the `agent-browser` binary; defaults to `agent-browser` on `PATH`. |

Keys are read from the environment on every call; there is no config file.

### Web search fallback

`search_web` asks one Engine at a time and moves to the next on failure or an empty answer. The default `auto` order puts keyed Engines first (Exa, Tavily, Parallel, TinyFish), then keyless ones last (SearXNG when `SEARXNG_URL` is set, Exa MCP), so search keeps working when every key is out of quota. DuckDuckGo runs only when you list it in `WEB_SEARCH_ENGINES` or name it explicitly (`engine: "duckduckgo"` / `--engine duckduckgo`).

A failure is remembered in memory for that Engine, so the next call does not repeat a request that cannot succeed; each CLI call is a new process and starts every Engine fresh. Error kinds, durations, and the full Payload/Rendering contract: `docs/tool-contracts.md` (`search_web`, `fetch_page`) and `docs/adr/0004-engine-fallback-state-machine.md`. The Payload names the Engine that answered and lists every Fallback with its `kind` and `message`; the rendering carries one line such as "Answered by exa after tavily (quota)". Naming an `engine` asks only that Engine, with no fallback, and surfaces its real error.

One caution: Exa MCP's terms are ambiguous for keyless use — Exa's terms restrict bots while its docs invite keyless MCP use. If you would rather not use it, drop it from the order:

```bash
export WEB_SEARCH_ENGINES="exa,tavily,parallel,tinyfish,searxng"
```

### Browser rendering (optional)

`fetch_page` uses plain HTTP by default. Rendering a JavaScript page needs `browser: true` (tool) or `--browser` (CLI), which runs a user-installed `agent-browser`:

```bash
npm install -g agent-browser
agent-browser install
agent-browser --version   # must print 0.45.0 or newer
```

Limits, in plain terms:

- Explicit only. A thin or blocked page suggests a retry with `browser: true`; nothing launches a browser by surprise. A missing or too-old binary is a clear `unavailable` error with these install steps, never a silent downgrade to plain HTTP.
- Runs its own headless Chrome in a fresh, isolated profile: no logins, no cookies, no `--profile`/`--state`, no auto-connect to your Chrome, and no ScienceDirect-specific code.
- The requested URL and the final URL are checked against the same blocked-address rules as the HTTP path, and content is discarded if the page lands on a blocked address. Accepted gap: requests Chrome makes itself (redirects and subresources) are not guarded, and DNS rebinding is possible — see `docs/adr/0006-browser-strategy-accepted-gap.md`.

## Develop

`npm run check` is the full offline gate: lint, format, two typechecks, tests. Every `fetch` in the tests is stubbed, so the suite uses no provider quota.

`npm run smoke` is the live check, one call to each of the six `academic_search` Providers. Run it by hand only: arXiv's throttle and OpenAlex's daily budget make repeated automated runs a violation.

Release steps for maintainers: `docs/releasing.md`.

## Reference

Each line names the material and the branch that reaches it.

- **Paper, Payload, Rendering**: `docs/tool-contracts.md`, `docs/adr/0001-tool-output-contract.md`. Reach when changing parameters, output schemas, or rendering.
- **Fan-out, Partial failure**: `docs/adr/0002-fanout-policy.md`, `docs/adr/0003-paper-detail-merge.md`, `src/search.ts`, `src/providers/registry.ts`. Reach when changing search or detail behaviour.
- **Engine, Fallback, safe fetch**: `docs/adr/0004-engine-fallback-state-machine.md`, `docs/adr/0005-fetch-runtime-dependencies.md`, `docs/adr/0006-browser-strategy-accepted-gap.md`, `docs/research/keyed-engine-contracts.md`, `docs/research/keyless-engine-contracts.md`, `docs/research/page-extraction-stack.md`, `docs/research/agent-browser-strategy.md`, `src/web-search.ts`, `src/engines/registry.ts`. Reach when changing web search, fallback, fetching, or the browser path.
- **Snowball**: `docs/research/crossref-scope.md`, `src/tools/snowball.ts`. Reach for the Crossref/OpenAlex split and the DOI gap.
- **Provider, alphaXiv, HuggingFace**: `docs/research/alphaxiv-integration.md`, `src/providers/`. Reach when adding or changing a Provider.
- **Tool surface**: `src/tools/research-tools.ts`. Reach for the pointer, the hiding hook, and the pi-web-access config reader.
- **CLI and bundle**: `src/cli.ts`, `bin/pi-research.mjs`, `scripts/build-cli.mjs`. Reach when changing parsing, output policy, or what the bundle contains.
- **Agent skill**: `skills/pi-research/SKILL.md`. Reach when the CLI's flags or failure modes change.
- **Vocabulary**: `GLOSSARY.md`. Reach before naming a field or tool.
