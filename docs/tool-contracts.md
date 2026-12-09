# Tool contracts

Prototype artifact for review. Schemas are TypeBox; every example output is what a real response
would look like, trimmed. Decisions behind these shapes live in ADR 0001 (output contract), ADR 0002
(fan-out), and ADR 0003 (`paper_detail` merge).

## `Paper`

The normalized record every tool speaks. `SearchResult` is retired.

```ts
export const Paper = Type.Object({
  title:     Type.String(),
  url:       Type.String({ description: "DOI link when known, otherwise the provider page." }),
  doi:       Type.Optional(Type.String({ description: "Bare DOI, no https://doi.org/ prefix." })),
  arxivId:   Type.Optional(Type.String({ description: "Bare id, no version suffix." })),
  authors:   Type.Array(Type.String(), { description: "Display names, in order." }),
  venue:     Type.Optional(Type.String()),
  year:      Type.Optional(Type.Number()),
  abstract:  Type.Optional(Type.String({ description: "Cut at 400 chars; absent when no provider had one." })),
  abstractTruncated: Type.Optional(Type.Boolean()),
  pdfUrl:    Type.Optional(Type.String({ description: "Direct PDF link, only when open." })),
  citationCount: Type.Optional(Type.Number({ description: "OpenAlex only. Absent when OpenAlex has no record." })),
  providers: Type.Array(Type.String(), { description: "Every provider that contributed a field." }),
  score:     Type.Optional(Type.Number({ description: "Relevance score from the primary provider, when it has one." })),
});
```

> **Open question for review.** ADR 0003 makes precedence per field, so a merged record has more
> than one source. `provider: string` (the shape agreed in Kontrak output tool) cannot express
> that, so this prototype proposes `providers: string[]`. Reject it and we either lose provenance
> or keep a `provider` that is only true for single-provider calls.

Example:

```json
{
  "title": "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
  "url": "https://doi.org/10.48550/arXiv.2005.11401",
  "doi": "10.48550/arXiv.2005.11401",
  "arxivId": "2005.11401",
  "authors": ["Patrick Lewis", "Ethan Perez", "Aleksandra Piktus"],
  "venue": "NeurIPS",
  "year": 2020,
  "abstract": "Large pre-trained language models have been shown to store factual knowledge in their parameters…",
  "abstractTruncated": true,
  "pdfUrl": "https://arxiv.org/pdf/2005.11401",
  "citationCount": 12841,
  "providers": ["crossref", "openalex", "arxiv"],
  "score": 0.94
}
```

## `academic_search`

```ts
parameters: Type.Object({
  query:      Type.String(),
  numResults: Type.Optional(Type.Number({ description: "Default 10, max 50." })),
  provider:   Type.Optional(StringEnum(
                ["auto", "arxiv", "semantic-scholar", "openalex", "crossref", "garuda", "ieee"] as const)),
})

outputSchema: Type.Object({
  query:     Type.String(),
  providers: Type.Array(Type.String(), { description: "Providers that answered with at least one paper." }),
  results:   Type.Array(Paper),
  errors:    Type.Array(Type.Object({ provider: Type.String(), message: Type.String() })),
})
```

`errors` is always present, empty when everything answered. Example:

```json
{
  "query": "retrieval augmented generation",
  "providers": ["arxiv", "openalex", "crossref", "semantic-scholar"],
  "results": [ /* 10 Paper objects */ ],
  "errors": [
    { "provider": "garuda", "message": "timeout after 2500ms" },
    { "provider": "ieee", "message": "HTTP 403" }
  ]
}
```

This result is `isError: true` only when `providers.length === 0`, or when
`providers.length < 3 && results.length < 3` — per ADR 0001 as amended by ADR 0002.

## `paper_detail`

```ts
parameters: Type.Object({
  id: Type.String({ description: "DOI, arXiv id, GARUDA id/URL, or a URL to resolve." }),
})

outputSchema: Type.Object({
  paper:  Paper,
  errors: Type.Array(Type.Object({ provider: Type.String(), message: Type.String() })),
})
```

The abstract here is **not** truncated — a detail call exists to get the full text. Merged per
ADR 0003: Crossref for bibliographic fields, arXiv then S2 for `arxivId`, OpenAlex then S2 for
`pdfUrl`, longest abstract wins.

```json
{
  "paper": { "title": "…", "abstract": "…full text, ~1800 chars…", "providers": ["crossref", "openalex"] },
  "errors": [{ "provider": "semantic-scholar", "message": "rate limit (429), not retried" }]
}
```

## `download_paper`

No `outputSchema` — it returns a filesystem path, not data (ADR 0001).

```ts
parameters: Type.Object({
  paperId: Type.String({ description: "arXiv id (e.g. '2301.12345') or full arXiv URL." }),
})
```

Content: `Downloaded to: /Users/…/Downloads/arxiv/2301.12345.pdf`

## `cite`

```ts
parameters: Type.Object({
  id:     Type.String(),
  format: StringEnum(["apa", "ieee", "vancouver", "chicago", "harvard", "bibtex", "ris", "csl-json"] as const),
})

outputSchema: Type.Object({
  id:       Type.String(),
  format:   Type.String(),
  citation: Type.String({ description: "Ready to paste. Formatting artifacts are not cleaned up." }),
})
```

Backed by `GET https://doi.org/{doi}` with the format in the `Accept` header:

| format | Accept |
|---|---|
| `bibtex` | `application/x-bibtex` |
| `ris` | `application/x-research-info-systems` |
| `csl-json` | `application/vnd.citationstyles.csl+json` |
| `apa`, `ieee`, `vancouver`, `chicago`, `harvard` | `text/x-bibliography; style=<format>` |

```json
{
  "id": "10.48550/arXiv.2005.11401",
  "format": "bibtex",
  "citation": "@inproceedings{Lewis_2020,\n\tdoi = {10.48550/arXiv.2005.11401},\n\t…\n}"
}
```

## `snowball`

```ts
parameters: Type.Object({
  id:         Type.String(),
  direction:  Type.Optional(StringEnum(["backward", "forward", "both"] as const, { description: "Default 'both'." })),
  numResults: Type.Optional(Type.Number({ description: "Per direction. Default 10." })),
})

outputSchema: Type.Object({
  seed:       Paper,
  references: Type.Array(Paper, { description: "Backward. Crossref message.reference[]." }),
  citations:  Type.Array(Paper, { description: "Forward. OpenAlex filter=cites:{W-id}." }),
  errors:     Type.Array(Type.Object({ provider: Type.String(), message: Type.String() })),
})
```

Asymmetry is deliberate and must survive in the rendering: only 52 of 97 reference entries on the
live Crossref sample carried a DOI, so `references` will regularly contain papers with no `doi`.

```json
{
  "seed": { "title": "…", "doi": "10.48550/arXiv.2005.11401" },
  "references": [ /* Paper, some with doi absent */ ],
  "citations":  [ /* Paper from OpenAlex */ ],
  "errors": [{ "provider": "crossref", "message": "52/97 references carry a DOI" }]
}
```

## `alpha_search`

```ts
parameters: Type.Object({
  query: Type.String(),
  mode:  Type.Optional(StringEnum(["semantic", "keyword", "agentic", "both", "all"] as const, { description: "Default 'semantic'." })),
})

outputSchema: Type.Object({
  query:   Type.String(),
  results: Type.Array(Paper),
  errors:  Type.Array(Type.Object({ provider: Type.String(), message: Type.String() })),
})
```

Plain fetch against `https://api.alphaxiv.org/search/v2/paper/fast`. Not part of
`academic_search`'s fan-out — the endpoint is undocumented, so a regression there must not be able
to degrade every search. `@companion-ai/alpha-hub` is not a dependency (ADR by way of ticket
Integrasi alphaXiv).

## `hf_search`

```ts
parameters: Type.Object({
  query:      Type.String(),
  type:       Type.Optional(StringEnum(["model", "dataset", "space", "all"] as const, { description: "Default 'model'." })),
  numResults: Type.Optional(Type.Number({ description: "Per type. Default 10." })),
})

export const HfRepo = Type.Object({
  id:          Type.String({ description: "e.g. 'Qwen/Qwen3.8-27B'." }),
  type:        Type.String({ description: "model | dataset | space" }),
  downloads:   Type.Optional(Type.Number()),
  likes:       Type.Optional(Type.Number()),
  pipelineTag: Type.Optional(Type.String()),
  library:     Type.Optional(Type.String()),
  lastModified: Type.Optional(Type.String({ description: "ISO 8601." })),
  license:     Type.Optional(Type.String({ description: "Harvested from tags[], e.g. 'apache-2.0'." })),
  baseModel:   Type.Optional(Type.String({ description: "Harvested from tags[], e.g. 'Qwen/Qwen3.8-27B'." })),
  gated:       Type.Boolean(),
});

outputSchema: Type.Object({
  query:   Type.String(),
  type:    Type.String(),
  results: Type.Array(HfRepo),
  errors:  Type.Array(Type.Object({ provider: Type.String(), message: Type.String() })),
})
```

```json
{
  "query": "Qwen3",
  "type": "model",
  "results": [
    {
      "id": "Qwen/Qwen3.8-27B",
      "type": "model",
      "downloads": 2383,
      "likes": 941,
      "pipelineTag": "image-text-to-text",
      "library": "peft",
      "lastModified": "2026-11-21T04:31:16.000Z",
      "license": "apache-2.0",
      "baseModel": "Qwen/Qwen3.8-27B",
      "gated": false
    }
  ],
  "errors": []
}
```

## `search_web`

Open-web search through **Engines**, one at a time, with a **Fallback** to the next Engine
on failure or an empty answer (ADR 0004). Web pages, not academic papers — `academic_search`
is the paper tool. Engines run sequentially, never in parallel, so one query does not spend
quota on several Engines. Default `auto` order: keyed Engines first (Exa, Tavily, Parallel,
TinyFish), then keyless (SearXNG when `SEARXNG_URL` is set, Exa MCP). DuckDuckGo is opt-in
only: it runs when listed in `WEB_SEARCH_ENGINES` or named explicitly. `WEB_SEARCH_ENGINES`
replaces both the order and the membership of `auto`; keys are read from the environment on
every call.

```ts
parameters: Type.Object({
  query:          Type.String(),
  numResults:     Type.Optional(Type.Number({ description: "Default 10, max 20." })),
  engine:         Type.Optional(StringEnum(
                    ["auto", "exa", "tavily", "parallel", "tinyfish", "searxng", "exa-mcp", "duckduckgo"] as const,
                    { description: "'auto' walks the Engine order; a named Engine gets no Fallback." })),
  domains:        Type.Optional(Type.Array(Type.String(), { description: "Only these sites and their subdomains; scheme/www./path stripped." })),
  excludeDomains: Type.Optional(Type.Array(Type.String(), { description: "These sites and their subdomains are excluded." })),
  recency:        Type.Optional(StringEnum(["day", "week", "month", "year"] as const)),
})

export const WebResult = Type.Object({
  title:         Type.String(),
  url:           Type.String(),
  snippet:       Type.String({ description: "Cut at 600 chars." }),
  engine:        Type.String(),
  publishedDate: Type.Optional(Type.String({ description: "YYYY-MM-DD when known." })),
});

outputSchema: Type.Object({
  query:      Type.String(),
  engine:     Type.Union([Type.String(), Type.Null()], { description: "Engine that answered, or null when every Engine failed." }),
  results:    Type.Array(WebResult),
  fallbacks:  Type.Array(Type.Object({ engine: Type.String(), kind: Type.String(), message: Type.String() })),
  tried:      Type.Array(Type.String(), { description: "Engines tried, in order." }),
  filters:    Type.Object({
                domains: Type.String({ description: "native | client | none" }),
                recency: Type.String({ description: "native | partial | none" }),
              }),
  provenance: Type.Literal("untrusted_web_data"),
})
```

Domain filters are re-applied client-side after the Engine answers, so an Engine that
mis-filters cannot leak off-domain results; a filter that empties the list counts as an
empty answer and the chain moves on. `filters` records how each filter was enforced for the
answering Engine. Results are de-duplicated by canonical URL within the answering Engine.

```json
{
  "query": "agent-browser release notes",
  "engine": "exa",
  "results": [
    { "title": "agent-browser releases", "url": "https://example.com/releases",
      "snippet": "…", "engine": "exa", "publishedDate": "2026-12-01" }
  ],
  "fallbacks": [{ "engine": "tavily", "kind": "quota", "message": "…" }],
  "tried": ["tavily", "exa"],
  "filters": { "domains": "native", "recency": "none" },
  "provenance": "untrusted_web_data"
}
```

**Rendering.** The untrusted-content banner first, then — after a Fallback — one line such as
`Answered by exa after tavily (quota)`, then numbered results (`### N. title` / `URL:` /
snippet), matching the paper rendering.

**Errors and states.** An all-empty answer is a success (`isError: false`, `results: []`,
`engine` set to the Engine that answered empty). The call is `isError: true` only when no
Engine returned results and at least one failed; the Payload still comes back with
`engine: null` and `fallbacks` filled. The rendering headline names the most actionable kind
first (auth, config, quota, rate_limit, blocked, transient, network), with one action hint
per failed Engine. A named `engine` has no Fallback, is tried even while cooling down, and
is refused only when it has no key or is `disabled_for_session`.

Each Engine adapter maps its own signals to one of seven kinds; no other code decides a kind.
State is in memory only (a CLI call is a new process, so every Engine starts `ready`):

| Kind | State | Duration |
|---|---|---|
| `auth`, `config` | `disabled_for_session` | until the process restarts or pi reloads |
| `quota` | `cooling_down` | `Retry-After` if sent, else 1 hour |
| `rate_limit` | `cooling_down` | `Retry-After` capped at 5 minutes, else 60 seconds |
| `blocked` | `cooling_down` | 30 minutes |
| `transient`, `network` | `cooling_down` | 30 seconds |
| empty answer | no change | none |

Budgets: 8 seconds per Engine, 25 seconds overall, covering the body read. A user cancel
stops the whole chain.

**CLI.** `pi-research web <query> [--engine <name>] [--num-results N] [--domain D]... [--exclude-domain D]... [--recency day|week|month|year] [--json]`.
Exit codes: `0` success, `1` tool/runtime error, `2` usage error.

## `fetch_page`

Reads one URL into text: markdown for HTML, plain text for PDF/JSON/XML/other `text/*`.
Only `http`/`https` public URLs — loopback, private, link-local, metadata and other blocked
addresses are refused at connection time and on every redirect (at most 5 hops). Bodies are
capped (5 MB HTML/text, 20 MB and 100 pages for PDF; over the cap is an error) under one
30-second clock. `browser: true` is explicit opt-in only and renders JavaScript through a
user-installed `agent-browser` (>= 0.45.0) in a fresh isolated profile — see ADR 0006 for
the accepted gap (requests Chrome makes itself are not guarded).

```ts
parameters: Type.Object({
  url:       Type.String({ description: "http or https URL, no embedded credentials." }),
  maxChars:  Type.Optional(Type.Number({ description: "Default 20000, max 100000." })),
  browser:   Type.Optional(Type.Boolean({ description: "Render via agent-browser. Default false." })),
})

outputSchema: Type.Object({
  url:         Type.String(),
  finalUrl:    Type.String({ description: "Final URL after redirects." }),
  title:       Type.String(),
  content:     Type.String({ description: "Extracted text, cut at maxChars." }),
  contentType: Type.String({ description: "Normalized media type of the response." }),
  truncated:   Type.Boolean(),
  totalChars:  Type.Number({ description: "Length of the full extracted text, before the cut." }),
  thin:        Type.Boolean({ description: "True when a 2xx page extracted to under 200 characters — probably needs JavaScript." }),
  strategy:    Type.Union([Type.Literal("http"), Type.Literal("browser")]),
  provenance:  Type.Literal("untrusted_web_data"),
})
```

**Rendering.** The untrusted-content banner, then a header (`Title:`, `URL: <finalUrl>`, and
`Truncated: N of M characters` when cut), a `browser: true` suggestion when a thin HTML page
extracted little and the browser is available, then the content. There is no paging: call
again with a larger `maxChars` for more.

**Errors.** A failed fetch is `isError: true` with a message and no Payload: `HTTP <status>`
for a non-2xx response (a Cloudflare challenge on 403/503 is reported as `blocked`, with the
browser suggestion when available), `Unsupported content type: <media type>` for non-text
bodies, and `could not fetch <url>: <reason>` otherwise. Browser failures are classified by
message into `agent-browser <kind>:` with kind `unavailable` (missing/too-old binary, with
install steps; never a silent fallback to plain HTTP), `navigation`, `timeout`, or `blocked`
(including a final URL that lands on a blocked address — content is discarded).

**CLI.** `pi-research fetch <url> [--max-chars N] [--browser] [--json]`.
Exit codes: `0` success, `1` tool/runtime error, `2` usage error.

## `deep_research`

Researches a question through web search and academic search and returns a **Digest** (ADR 0007):
ranked **Passages** (excerpts of at most about 400 characters) grouped under numbered sources.
It reads pages itself — `fetch_page` stays the drill-down path — but never returns page text, and
takes no `engine` and no `numResults`: `depth` decides how much work runs. Papers contribute
their abstract only, never their PDF; a Paper with no abstract gives no Passage and counts as
skipped. Web and academic Passages share one ranking, with at most 6 of the 12 Passages from
either kind when both are present. `domains`/`excludeDomains` apply to web sources only;
`recency` applies to Papers by `year` — the Payload `filters` field and a Rendering note say so.

```ts
parameters: Type.Object({
  query:      Type.String({ description: "The question; Passages are scored against it." }),
  depth:      Type.Optional(StringEnum(["quick", "standard", "deep"] as const,
                { description: "Default 'standard'. Page caps 6 / 15 / 30." })),
  queries:    Type.Optional(Type.Array(Type.String(),
                { description: "Caller Sub-queries (at most 8); they run in full at any depth." })),
  sources:    Type.Optional(Type.Array(StringEnum(["web", "academic"] as const),
                { description: "Source kinds to search. Default both." })),
  maxChars:   Type.Optional(Type.Number({ description: "Digest cap, both channels. Default 8000, max 30000." })),
  domains:        Type.Optional(Type.Array(Type.String(), { description: "Web only." })),
  excludeDomains: Type.Optional(Type.Array(Type.String(), { description: "Web only." })),
  recency:    Type.Optional(StringEnum(["day", "week", "month", "year"] as const,
                { description: "Undated results are kept." })),
})

export const DeepPassage = Type.Object({
  text:    Type.String(),
  source:  Type.Number({ description: "Number of the source in sources[]." }),
  heading: Type.Optional(Type.String({ description: "Heading trail nearest the Passage." })),
  date:    Type.Optional(Type.String({ description: "YYYY-MM-DD when the source is dated." })),
});

export const DeepSource = Type.Object({
  number:  Type.Number(),
  url:     Type.String(),
  title:   Type.String(),
  kind:    Type.String({ description: "'web' or 'academic'." }),
  engine:  Type.Optional(Type.String({ description: "Web sources only." })),
  status:  Type.Union([Type.Literal("read"), Type.Literal("snippet"),
                      Type.Literal("failed"), Type.Literal("abstract")]),
  snippet: Type.Optional(Type.String()),
  reason:  Type.Optional(Type.String()),
  authors: Type.Optional(Type.Array(Type.String(), { description: "Academic only: first three authors." })),
  venue:   Type.Optional(Type.String()),
  year:    Type.Optional(Type.Number()),
  doi:     Type.Optional(Type.String({ description: "Academic only: bare DOI." })),
  arxivId: Type.Optional(Type.String()),
  providers: Type.Optional(Type.Array(Type.String(), { description: "Academic only." })),
});

outputSchema: Type.Object({
  query:        Type.String(),
  subQueries:   Type.Array(Type.Object({
                  text:   Type.String(),
                  origin: Type.Union([Type.Literal("caller"), Type.Literal("expanded")]),
                })),
  depth:        Type.String(),
  sourceKinds:  Type.Array(Type.String(), { description: "Requested kinds: 'web' and/or 'academic'." }),
  passages:     Type.Array(DeepPassage, { description: "Array order is the rank; no scores." }),
  sources:      Type.Array(DeepSource),
  skipped:      Type.Object({
                  count:    Type.Number(),
                  examples: Type.Array(Type.Object({
                    url: Type.String(), title: Type.String(), reason: Type.String(),
                  })),
                }),
  partial:      Type.Boolean(),
  partialReason: Type.Optional(Type.String()),
  errors:       Type.Array(Type.Object({
                  engine: Type.Optional(Type.String()),
                  kind:   Type.String(),
                  message: Type.String(),
                  hint:   Type.Optional(Type.String()),
                })),
  errorCount:   Type.Number({ description: "Total deduplicated errors; errors[] is capped at 5." }),
  stats:        Type.Object({
                  subQueries: Type.Number(),
                  pagesAttempted: Type.Number(),
                  pagesRead: Type.Number(),
                  passages: Type.Number(),
                  durationMs: Type.Number(),
                }),
  truncated:    Type.Boolean(),
  droppedPassages: Type.Number(),
  filters:      WebSearchFilters,
  provenance:   Type.Literal("untrusted_web_data"),
})
```

**Depth table** (mechanical Sub-query cap / pages read / wall clock / read concurrency / PDF
pages per call / academic calls at most):

| depth | Sub-queries | Pages | Wall clock | Concurrency | PDFs | Academic calls |
|---|---|---|---|---|---|---|
| `quick` | 1 | 6 | 20 s | 4 | 1 | 1 |
| `standard` (default) | 3 | 15 | 60 s | 6 | 2 | 3 |
| `deep` | 5 | 30 | 120 s | 8 | 3 | 4 |

Caller `queries` always run in full regardless of the cap (at most 8). At `standard`/`deep`
(mechanical expansion, `deep` adds a feedback round) Sub-queries are expanded from the question
unless the caller supplied its own.

**Caps.** Passage caps: at most 3 Passages per page, 5 per domain (web only), 6 per kind of the
12 kept when both kinds are present. Both channels carry the whole Digest within `maxChars`
(default 8,000, maximum 30,000): over the cap the lowest-ranked Passages are dropped whole —
never cut mid-sentence — `truncated` is set and `droppedPassages` counted. PDFs contribute
Passages only up to the per-depth PDF cap. Pages behind a *returned* Passage are stored in the
shared in-memory page cache, so a later `fetch_page` for the same URL reads through it without
network (only `deep_research` writes that cache; its lifetime is the process).

**Rendering.** The untrusted-content banner, then a header line
(`Query: … | depth: … | Sub-queries: … | Pages read: N | Ns`, plus `partial: <reason>` when
partial; a `Note: domain filters apply to web sources only.` line when domain filters were set
with academic sources included), then one block per contributing source in rank order —
`### N. <title>` (academic: `authors (year), title, venue, [academic], DOI: …`), `URL: …`, then
each Passage under an optional `§ <heading>` line — then `Not read: N skipped` and a hint to
call `fetch_page` for a source in full. An empty result renders `No passages found.` with the
Sub-queries searched; a failed call renders the headline error (ADR 0004 kind ranking), one line
per error, and any failed sources.

**Outcomes.** `isError` only when nothing was gathered and a failure occurred (including an
invalid `sources`/`queries` selection, which renders as an error Digest); the Payload still
comes back. `partial` is set — and named in `partialReason` and the Rendering header — only when
the deadline hit, reading stopped for time, a Sub-query got no answer from any Engine or
Provider, or a whole side degraded (academic: fewer than 3 Providers answered and fewer than
3 Papers, or the academic call threw). A Fallback to another Engine, one Provider timing out,
and individual blocked or oversize pages do not set `partial`; they still appear in `errors[]`
and `sources[].status`. Progress goes through the host's update hook, one line per phase, and
never enters the Payload.

**CLI.** `pi-research deep <query> [--depth quick|standard|deep] [--queries Q]... [--sources web,academic] [--max-chars N] [--domain D]... [--exclude-domain D]... [--recency day|week|month|year] [--json]`.
Exit codes: `0` success, `1` tool/runtime error, `2` usage error.

## `research_tools`

The only tool the model sees directly. No `outputSchema` — its consumer is the model, not a script,
and `ALL_TOOLS` already serves scripts. Parameters: `{}`.

Content:

```
Hidden research tools (callable from codemode only):
- academic_search        → tools.academic_search({ query: "..." })
- paper_detail           → tools.paper_detail({ id: "10.1234/abcd" })
- download_paper         → tools.download_paper({ paperId: "2301.12345" })
- cite                   → tools.cite({ id: "...", format: "bibtex" })
- snowball               → tools.snowball({ id: "..." })
- alpha_search           → tools.alpha_search({ query: "..." })
- hf_search              → tools.hf_search({ query: "Qwen3", type: "model" })
- search_web             → tools.search_web({ query: "..." })
- fetch_page             → tools.fetch_page({ url: "https://example.com" })
- deep_research          → tools.deep_research({ query: "..." })
- web_search             → tools.web_search({ query: "..." })
- fetch_content          → tools.fetch_content({ url: "..." })
- get_search_content     → tools.get_search_content({ ... })
- source_check           → tools.source_check({ ... })
```

`content` for every paper data tool renders at most 10 papers as `### N. title` / `URL:` / snippet, and
appends one line per entry in `errors`. `search_web` uses the same numbered layout over its
results (see its Rendering above); `fetch_page` renders its header plus content. `structuredContent` carries all fields regardless.

## MCP server surface

`pi-research mcp` (ADR 0008, ADR 0009) is a hand-rolled, stdio-only JSON-RPC server inside the
CLI bundle — no MCP SDK at runtime, no HTTP/SSE transport, no daemon. It speaks both the legacy
`initialize` handshake and the modern `server/discover` revision, and advertises only the
`tools` capability. Setup snippets per client live in the README (`MCP server`); this section is
the authoritative contract for the surface itself.

**Tools.** By default it declares the core five — `search_web`, `fetch_page`, `deep_research`,
`academic_search`, `paper_detail` — in that order, and `tools/list` for the core set stays under
about 4,000 characters (short MCP-specific descriptions, at most 300 characters each; read-only,
non-destructive, idempotent, open-world annotations on the core five). `pi-research mcp --tools
<value>` widens the set: `all` declares all ten data tools, the groups `core`, `cite` and
`snowball` (the latter two are their single tools), and individual tool names compose, deduplicated
in canonical order. `download_paper` is reachable only via `all` or its own name, and is the one
tool not annotated read-only (it writes a PDF).

**One channel.** Every result is the Rendering in `content`, capped at 32,000 characters
(cut at a paragraph, line, or sentence boundary when one exists, never mid-word or
mid-sentence); the
server sends no `structuredContent` and declares no `outputSchema` on any tool, so no client
sees the same Digest twice. (The pi/CLI surfaces keep both channels; ADR 0007's "each channel
carries the whole Digest" holds because the Rendering alone does.)

**Errors.** A tool failure is a normal result with `isError: true` and the message as text —
never a protocol error. An invalid argument (missing field, wrong type, unknown enum) or an
unknown tool is a JSON-RPC `-32602` Invalid params error. Malformed JSON is `-32700`, an unknown
method `-32601`. An unknown `--tools` value is a startup error: nonzero exit, the reason on
stderr, no protocol output.

**`fetch_page` here.** No `browser` parameter (launching a Chrome would break the memory
targets below); `maxChars` defaults to 12,000 and is clamped to at most 30,000 before execution,
not merely rejected by the schema.

**Progress and cancellation.** A call carrying a progress token (legacy `_meta.progressToken`
or the modern `io.modelcontextprotocol/progressToken`) gets one `notifications/progress` per
phase line the tool reports, monotonic; without a token, no progress is sent. A
`notifications/cancelled` aborts the call — a queued call cancelled before it starts never runs.
Progress does not extend the clamp below.

**Time clamp.** Every call's wall clock is clamped to `PI_RESEARCH_MCP_MAX_SECONDS` (default
55 s), read per call; a positive integer overrides (120 or more restores a `deep_research`
`deep`-depth clock), anything else falls back to 55 s with a note on stderr. This is below the
60 s timeout several clients use, so a `standard` call fits instead of being abandoned at the
edge. A deadline-hit `deep_research` therefore returns its partial Digest, not an error.
The clamp is measured from call arrival (queue wait counts): a queued `deep_research`
gets only the remaining budget, and a non-deep call that hits the cap returns a normal
`isError` result saying the server time cap was reached.

**Lifecycle.** The client starts the process; the process exits on stdin close, `SIGTERM` or
`SIGINT`, aborting in-flight (and queued) calls first with a short grace to settle. At most two
`tools/call` run at once; the rest queue FIFO. A single input line over 1 MiB is rejected with
`-32700` and discarded. Shutdown never writes partial responses.

**Footprint targets** (ADR 0008; measured per release, see `docs/releasing.md`): idle RSS at
most 64 MiB before first use (CI smoke asserts at most 96 MiB), at most 180 MiB after one page
fetch and one `deep_research` (raised from 160 MiB in #119 after the real bundle measured
169–170 MiB), first `tools/list` within 150 ms, idle CPU at most 0.5% over 60 seconds.
