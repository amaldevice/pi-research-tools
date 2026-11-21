# pi-research-tools

Academic research tools for [pi](https://github.com/earendil-works/pi-coding-agent). Ported from the unique parts of [mimo-web-search](https://github.com/your/mimo-web-search) — general web search is covered by pi's built-in `web_search`, so this package only ships what's missing:

| Tool | Description |
|---|---|
| `academic_search` | arXiv, Semantic Scholar, OpenAlex, GARUDA, IEEE. `provider: "auto"` fans out, merges, dedups. IEEE = REST, not Playwright. |
| `garuda_detail` | Full GARUDA article page (abstract, authors, PDF, citation) by id or URL. Plain `fetch`. |
| `download_paper` | arXiv PDF → `~/Downloads/arxiv/`. |

All providers keyless — no API keys or config needed.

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
