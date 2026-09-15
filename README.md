# pi-research-tools

Academic research tools for [pi](https://github.com/earendil-works/pi-coding-agent). Ported from the unique parts of [mimo-web-search](https://github.com/your/mimo-web-search) — general web search is covered by pi's built-in `web_search`, so this package only ships what's missing:

| Tool | Description |
|---|---|
| `academic_search` | Papers from arXiv, Semantic Scholar, OpenAlex, GARUDA (Indonesian journals), IEEE Xplore. `provider: "auto"` fans out across all sources, merges, and dedups by URL. |
| `download_paper` | Download an arXiv paper PDF to `~/Downloads/arxiv/` (ID or URL). |

All providers are keyless — no API keys or config needed.

## Install

```bash
pi install git:github.com/you/pi-research-tools
```

Or try without installing:

```bash
pi -e /path/to/pi-research-tools
```

## Test

```bash
npm test
```
