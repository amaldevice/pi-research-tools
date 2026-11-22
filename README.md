# pi-research-tools

Academic research tools for [pi](https://github.com/earendil-works/pi-coding-agent).

## Scope

The package owns three things:

1. **Academic tools** — paper search, detail, and download.
2. **A `research_tools` pointer** — the one tool the model sees, listing what is callable from
   codemode scripts.
3. **Hiding** — its own tools, and pi-web-access's, stay out of the main context while remaining
   callable from codemode.

Hiding now lives in this package (via the pointer's `prepareLoadout` hook); the separate
`~/.pi/agent/extensions/hide-research-tools.ts` extension is gone. `research_tools` is the only
research tool declared to the model in the main context. The other tools stay registered and
callable from codemode scripts, and pi-web-access's tools are hidden too — including renamed
identifiers read from `~/.pi/agent/web-search.json` (or `~/.pi/web-search.json`).

## Tools

The main context sees only `research_tools`; call it to list the hidden tools currently registered.

| Tool | Description |
|---|---|
| `research_tools` | Pointer listing the hidden tools. Parameters: `{}`. No output schema. |
| `academic_search` | arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA, IEEE. `provider: "auto"` fans out, merges by DOI → arXiv id → title, and reports partial failures. |
| `paper_detail` | Resolve a DOI, arXiv id, GARUDA id/URL, or paper URL to a full merged record. |
| `download_paper` | arXiv PDF → `~/Downloads/arxiv/`. |
| `cite` | Format a DOI in APA, IEEE, Vancouver, Chicago, Harvard, BibTeX, RIS, or CSL-JSON. |
| `snowball` | Walk a seed DOI to Crossref references and OpenAlex citations. |
| `alpha_search` | Search alphaXiv directly, outside the fan-out. |
| `hf_search` | Find HuggingFace models, datasets, and spaces. |

## Keys

Every provider works keyless. Two optional keys lift rate limits:

- `OPENALEX_API_KEY` — free. Raises the daily budget and the request rate.
- `CROSSREF_MAILTO` — your email. Moves Crossref into its polite pool.

## Install

```bash
pi install git:github.com/amaldevice/pi-research-tools
```

Or try without installing:

```bash
pi -e /path/to/pi-research-tools
```

## CLI

The same seven tools are available as a standalone `pi-research` binary. It needs no pi runtime — only the peer dependencies listed above.

```bash
# Run from a clone without installing
npm run research -- search "retrieval augmented generation" --num-results 5
npm run research -- --help

# Or link the local bin globally (from the repo root)
npm link
pi-research search "retrieval augmented generation" --provider arxiv
```

Subcommands:

```bash
pi-research search <query> [--num-results N] [--provider auto|arxiv|semantic-scholar|openalex|crossref|garuda|ieee]
pi-research detail <id>
pi-research cite <id> --format apa|ieee|vancouver|chicago|harvard|bibtex|ris|csl-json
pi-research snowball <id> [--direction backward|forward|both] [--num-results N]
pi-research alpha <query> [--mode semantic|keyword|agentic|both|all]
pi-research hf <query> [--type model|dataset|space|all] [--num-results N]
pi-research download <paperId>
```

The global `--json` flag works in any position and prints the tool's structured payload as pretty JSON instead of the human-readable rendering (it is not meaningful for `download`, which has no payload). Results go to stdout; tool errors go to stderr. Exit codes: `0` success, `1` tool/runtime error, `2` usage error.

```bash
pi-research search rag --provider arxiv --json
pi-research cite 10.1145/1327452.1327492 --format bibtex
```

## Test

```bash
npm test
```

The offline suite stubs every `fetch`; it never touches the network.

## Smoke check

```bash
npm run smoke
```

Calls each of the six `academic_search` providers once with a fixed query and exits non-zero if
any of them fails. This is a manual live check, so it is deliberately not part of `npm test`: the
arXiv throttle and OpenAlex's daily budget make repeated automated runs a violation, not a test.
