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
| `academic_search` | arXiv, Semantic Scholar, OpenAlex, GARUDA, IEEE. `provider: "auto"` fans out, merges, and dedups. |
| `garuda_detail` | Full GARUDA article page (abstract, authors, PDF, citation) by id or URL. |
| `download_paper` | arXiv PDF → `~/Downloads/arxiv/`. |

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

## Test

```bash
npm test
```
