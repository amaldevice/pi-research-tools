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
npm run research -- search "retrieval augmented generation" --num-results 5
npm run research -- cite 10.1145/3368089.3409742 --format apa --json
npm run research -- hf Qwen3 --type model
```

`pi-research --help` lists every subcommand and flag; after `npm link`, the binary is `pi-research`.
`--json` prints the Payload instead of the Rendering. Results go to stdout, errors to stderr.
Exit codes: `0` success, `1` tool or runtime error, `2` usage error.

## Configuration

Every Provider works keyless. Optional environment variables raise limits:

- `CROSSREF_MAILTO` — your email; moves Crossref into its polite pool.
- `OPENALEX_API_KEY` — free key; raises the daily budget and request rate.
- `HF_TOKEN` — sent to HuggingFace when present; public search works without it.

Renamed pi-web-access tools stay hidden: the pointer reads its config file, including
`PI_CODING_AGENT_DIR` and `XDG_CONFIG_HOME` locations.

## Install

```bash
pi install git:github.com/amaldevice/pi-research-tools
```

Or try without installing:

```bash
pi -e /path/to/pi-research-tools
```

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
