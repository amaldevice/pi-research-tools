# Deep research prior art and no-LLM passage ranking

Ticket: [amaldevice/pi-research-tools#99](https://github.com/amaldevice/pi-research-tools/issues/99)
("Research: deep research prior art and no-LLM passage ranking"), child of map
[#95](https://github.com/amaldevice/pi-research-tools/issues/95), blocks #100, #101 and #102.

Question: how do existing deep-research tools shape their output, and how can this package pick Passages
with no LLM? The ticket asks for options and trade-offs with a source per claim, and says not to decide.
This note does not decide. Terms follow `GLOSSARY.md` and the map: **Sub-query**, **Passage**, **Digest**,
**Fan-out**, **Engine**, **Provider**.

Everything below was gathered on 2026-12-09 on one machine (macOS 27.2 Darwin arm64, Node 24.16.0) in
scratch directories under `/tmp`. The repo was not modified except for this file. Numbers marked
"registry" come from `npm view`; "measured" means a script run on the samples in §2; "doc" means a quote
from the owner's documentation or source at the pinned commit. Section 8 lists what was not verified.

## 1. TL;DR

**Hosted deep-research APIs return a finished answer plus a source list. None returns the page text it read.**

| | Tavily `POST /research` | Exa `type: "deep"` search | Parallel Task API |
|---|---|---|---|
| Returns | report string (or object via `output_schema`) and `sources[] {title,url,favicon}` | `results[]` plus `output {content, grounding[]}` | `output {content, basis[]}` where `basis[]` has `citations[] {url,title,excerpts}`, `reasoning`, `confidence` |
| Page text returned | no | only if `contents` is requested | `excerpts` of cited pages only |
| Pages read vs pages cited | not stated (UNVERIFIED) | `results` = "selected"; `grounding` = cited | cited only in the final result; a sample of pages read appears in the SSE stream while the run is active |
| Mode | async, poll `GET /research/{id}` (or SSE) | sync (SSE optional) | async, poll or SSE |
| Stated latency | not stated | `deep-lite` ~4 s, `deep` 4–15 s, `deep-reasoning` 12–40 s | `lite` 10 s–2 min up to `ultra8x` 5 min–2 h |
| Cost | 4–110 credits (`mini`), 15–250 (`pro`) | $12–15 per 1k requests | $5–$2,400 per 1k runs by processor |
| Key | required | required | required |

**Open-source loops use an LLM to write Sub-queries and to reduce what they read.** Only GPT Researcher
selects text without an LLM (embedding cosine filter over 1000-character chunks). Open Deep Research and
dzhng/deep-research use one LLM call per page or per search result page set. None of the three uses BM25.

**No-LLM building blocks, measured on 3 pages (36,590 Markdown chars, 125 chunks) and a 30-page synthetic set:**

| Technique | Own code | Dependency | Measured on 125 chunks | Measured on 1,049 chunks |
|---|---|---|---|---|
| Chunk Markdown to ≤400 chars | about 20 lines (Appendix A) | `sentencex`, `sbd` (not run) | 0.4–1.3 ms per page | 24 ms for 30 pages |
| BM25 scoring | about 20 lines, no deps | `okapibm25` (80 KiB, 0 deps), `minisearch` (807 KiB, 0 deps) | 1.0 ms own, 0.5 ms okapibm25, 1.3 ms minisearch | 12 ms own |
| Near-duplicate removal | about 15 lines (shingles) or 15 lines (simhash) | `simhash-js` (13 KiB) | 0.1–0.3 ms top-20, 2.8 ms all 7,750 pairs | 86 ms shingles, 89 ms simhash, all scored chunks |
| Diversity (MMR, per-domain cap) | about 10 lines each | none found | 0.1–0.2 ms | 3 ms for 50→20 |
| Date extraction | read `published` that defuddle already returns | `chrono-node` (3,090 KiB) | not needed for the 3 pages | 14.6 ms per 27k chars, with false hits |
| Sub-query expansion | regex and templates | `compromise` (2.9 MB), `wink-nlp` (0.6 MB + 3.8 MB model) for entities (not run) | n/a | n/a (see §6) |

Rank 1 was on topic for 2 of 3 questions and off topic for the third (§5.2). Expansion by year or `site:`
produced the most new URLs, and those variants also drifted furthest from the question (§6.1).

## 2. Sources and method

| ID | Source |
|---|---|
| S1 | Tavily docs: [POST /research](https://docs.tavily.com/documentation/api-reference/endpoint/research), [GET /research/{id}](https://docs.tavily.com/documentation/api-reference/endpoint/research-get), [streaming](https://docs.tavily.com/documentation/api-reference/endpoint/research-streaming), [credits](https://docs.tavily.com/documentation/api-credits), [/search](https://docs.tavily.com/documentation/api-reference/endpoint/search.md) |
| S2 | Exa docs: [Deep Search](https://exa.ai/docs/search/deep-search.md), [/search reference](https://docs.exa.ai/reference/search), [pricing](https://exa.ai/docs/admin/pricing.md), [deprecations](https://exa.ai/docs/reference/deprecations.md), [Agent quickstart](https://exa.ai/docs/agent/quickstart.md) |
| S3 | Parallel docs: [Task quickstart](https://docs.parallel.ai/task-api/task-quickstart), [processors](https://docs.parallel.ai/task-api/guides/choose-a-processor.md), [research basis](https://docs.parallel.ai/task-api/guides/access-research-basis.md), [SSE](https://docs.parallel.ai/task-api/task-sse.md), [pricing](https://docs.parallel.ai/getting-started/pricing.md), [result endpoint](https://docs.parallel.ai/api-reference/tasks/retrieve-task-run-result.md), [Search API](https://docs.parallel.ai/api-reference/search/web.md), [Responses web search](https://docs.parallel.ai/responses-api/features/web-search-tool.md) |
| S4 | [assafelovic/gpt-researcher](https://github.com/assafelovic/gpt-researcher) at `5cdad9cb434754188b78bd998df18dd8d502cf7e`; [assafelovic/gptr-mcp](https://github.com/assafelovic/gptr-mcp) at `63884773685b1f12c7f0d9e283b3d71a5b9b5fda` |
| S5 | [langchain-ai/open_deep_research](https://github.com/langchain-ai/open_deep_research) at `1b7d2e80db9faa586165c60e09096dbbfd483a64` |
| S6 | [dzhng/deep-research](https://github.com/dzhng/deep-research) at `1f8f3e285bbc23e80b98a66a64effab9069f3ad4`; [stanford-oval/storm](https://github.com/stanford-oval/storm) at `fb951af7744dab086e34962e9bc6fe878e145f83` (`knowledge_storm/rm.py` only) |
| S7 | Robertson and Zaragoza, [The Probabilistic Relevance Framework: BM25 and Beyond](https://www.staff.city.ac.uk/~sbrp622/papers/foundations_bm25_review.pdf), 2009 (fetched, text extracted with unpdf) |
| S8 | Broder, [On the resemblance and containment of documents](https://www.cs.princeton.edu/courses/archive/spring13/cos598C/broder97resemblance.pdf), 1997 (fetched) |
| S9 | Manku, Jain and Das Sarma, [Detecting Near-Duplicates for Web Crawling](https://research.google.com/pubs/archive/33026.pdf), WWW 2007 (fetched) |
| S10 | Carbonell and Goldstein, [The Use of MMR, Diversity-Based Reranking](https://www.cs.cmu.edu/~jgc/publication/The_Use_MMR_Diversity_Based_LTMIR_1998.pdf), SIGIR 1998 (fetched) |
| S11 | [Elasticsearch similarity settings](https://www.elastic.co/docs/reference/elasticsearch/index-settings/similarity) and [Lucene `BM25Similarity` 9.10.0](https://lucene.apache.org/core/9_10_0/core/org/apache/lucene/search/similarities/BM25Similarity.html) (fetched) |
| S12 | npm registry (`npm view`) and installed `package.json` and READMEs under a scratch `node_modules` |
| S13 | This repo at `db5408a` (master): `src/fetch/html-markdown.ts`, `src/tools/fetch-page.ts`, `src/types.ts`, `src/engines/shared.ts`, `docs/research/page-extraction-stack.md` |

Hosted-API and open-source reading was done by two reader agents on primary sources only. I re-fetched and
grepped the claims that §3 and §4 rest on most: the GPT Researcher compression code, the Open Deep Research
`tavily_search` and `or True` lines, the dzhng search limit and breadth halving, the Tavily `sources[]`
fields, the Exa grounding text and prices, and the Parallel `sources_read_sample` example. The rest stands on
the reader agents' quotes.

**Chunking input.** `fetch_page` returns Markdown for HTML (S13: `extractHtmlToMarkdown` runs `defuddle`
with `linkedom`, `{ markdown: true }`) and plain text for PDFs (`unpdf`, per `page-extraction-stack.md`
§4.4). To match that input, the three HTML samples went through the same call, with `defuddle@0.19.13` and
`linkedom@0.18.15` (the versions pinned in `package.json`) installed in `/tmp/dr-research/work`. The
Markdown was saved as the `fetch_page` content would be, with `# <title>` prepended.

**Samples** (fetched 2026-12-09 with `curl`, saved under `/tmp/dr-research/pages`):

| Key | Type | URL | HTML bytes | Markdown chars | defuddle time |
|---|---|---|---|---|---|
| `wiki` | encyclopedia | https://en.wikipedia.org/wiki/Okapi_BM25 | 128,864 | 11,278 | 137 ms |
| `elastic` | vendor blog | https://www.elastic.co/blog/practical-bm25-part-2-the-bm25-algorithm-and-its-variables | 496,971 | 15,565 | 68 ms |
| `lucene` | API reference | https://lucene.apache.org/core/9_10_0/core/org/apache/lucene/search/similarities/BM25Similarity.html | 32,213 | 9,464 | 47 ms |
| `robertson` | PDF, 59 pages (extra) | S7 | 423,997 | 99,838 (plain text, 0 blank lines) | not timed |

Question used for the main run: "How do the k1 and b parameters affect BM25 term frequency saturation and
document length normalization?" Two more questions are in §5.2.

All timings are the median of 50 runs in one process (200 for the first BM25 run) unless a single run is
stated. Memory figures are RSS deltas from `process.memoryUsage()` and are noisy.

## 3. What hosted deep-research APIs return

### 3.1 Tavily Research

Source: S1. `POST https://api.tavily.com/research`, bearer key. It is a separate endpoint from `/search`
and `/extract`. Tavily describes it as "conducting multiple searches, analyzing sources, and generating a
detailed research report".

Request: `input` (required), `model` (`mini`, `pro`, `auto`), `stream`, `output_schema` (JSON Schema),
`citation_format` (`numbered`, `mla`, `apa`, `chicago`), `include_domains` / `exclude_domains` (max 20
each), `output_length` (`short`, `standard`, `long`), `files` (up to 5 `.txt`/`.md`/`.json`).

Response: the first call returns HTTP 201 with `request_id`, `status: "pending"`, `model`. Poll
`GET /research/{request_id}`: 202 while `pending` or `in_progress`, 200 when `completed`:

```json
{"request_id":"…","status":"completed",
 "content":"Research Report: … ## Executive Summary …",
 "sources":[{"title":"Latest AI Developments","url":"https://example.com/ai-news","favicon":"https://example.com/favicon.ico"}],
 "response_time":1.23,"usage":{"credits":16}}
```

(S1, GET /research/{id} page; `content` is an object when `output_schema` is set.)

- Read vs returned: `sources[]` is described as "sources used in the research". The docs do not say whether
  that means read, cited or only returned by search (UNVERIFIED). No page text is in the response.
- Streaming (`stream: true`): `tool_call` events (`Planning`, `WebSearch` with `queries[]`, `Generating`,
  `ResearchSubtopic` for `pro`), `tool_response` with discovered `sources[]`, `content` chunks, a final
  `sources` event, `done`. The streamed `WebSearch` queries are the only place the Sub-queries appear.
- Cost: 4–110 credits per request for `mini`, 15–250 for `pro`, dynamic inside those bounds. Free plan: 1,000
  credits per month. `/search` costs 1 credit (basic) or 2 (advanced).
- Latency: not stated on any page I fetched (UNVERIFIED).
- `/search` for comparison: `results[] {title, url, content (snippet), score, published_date, favicon}`, and
  `raw_content` only with `include_raw_content`.

### 3.2 Exa deep search

Source: S2. `POST https://api.exa.ai/search` with `"type": "deep"` (also `deep-lite`; `deep-reasoning` is
listed as legacy). Exa's separate Research API is retired: `/research/*` returns HTTP 410 (deprecations
page). The replacement for long runs is Exa Agent (`POST /agent/runs`, async, `output.text`,
`output.structured`, `output.grounding`).

Request: `query`, `type`, `additionalQueries` (Deep only, up to 10), `systemPrompt`, `outputSchema` (at most
10 properties, 2 levels of nesting), `stream`, `numResults`, `contents {highlights, text, summary}`.

Response (trimmed from the guide):

```json
{"results":[{"title":"Acme AI raises $30M Series B","url":"https://acme.example/news/series-b"}],
 "output":{"content":{"companies":[{"name":"Acme AI","round":"Series B","amount":"$30M"}]},
   "grounding":[{"field":"companies[0].amount",
     "citations":[{"title":"…","url":"…"}],"confidence":"high"}]},
 "costDollars":{"total":0.012}, "searchTime":4100}
```

Other top-level fields in the reference: `requestId`, `decisions`, `warnings`, `notices`. `results[]` items
carry `title`, `url`, `publishedDate`, `author`, `id`, `image`; the exact key names of per-result
`highlights`, `text` and `summary` were not confirmed (UNVERIFIED).

- Read vs returned: `results` is "the selected search results"; `output.grounding` lists the cited sources
  per field. No field lists pages read but not selected.
- `additionalQueries` is the one place a hosted API lets the caller supply Sub-queries.
- Latency (pricing page): `deep-lite` about 4 s, `deep` 4–15 s, `deep-reasoning` 12–40 s. Synchronous.
- Cost: $12 per 1k requests for `deep-lite` and `deep`, $15 for `deep-reasoning`, up to 10 results. $10
  starter credit, no card.
- Streaming chunk types: `text-delta`, `grounding`, `results`, `stream-reset`, `done`, `error`.

### 3.3 Parallel Task API

Source: S3. `POST https://api.parallel.ai/v1/tasks/runs` with header `x-api-key`, body `processor`,
`input`, optional `task_spec` (`output_schema` of type `json`, `text` or `auto`). The call returns at once
with status `queued`. The result is `GET /v1/tasks/runs/{run_id}/result` (blocking, `timeout` default 600 s,
408 if still running), or SSE, or a webhook.

```json
{"run":{"run_id":"trun_…","status":"completed","processor":"core"},
 "output":{"type":"json","content":{"gdp":"$3.1 trillion (2023)"},
   "basis":[{"field":"gdp","citations":[{"url":"https://…","title":null,"excerpts":["…"]}],
             "reasoning":"…","confidence":"high"}]}}
```

- Read vs returned: the final result carries only `basis`, the cited sources per field. While the run is
  active, the SSE event `task_run.progress_stats` carries `source_stats {num_sources_considered,
  num_sources_read, sources_read_sample[]}`, a sample and not the full list. The docs say this is not
  replayed after completion.
- The doc pages disagree on whether `confidence` and `excerpts` appear for every processor (research basis
  page says all, result endpoint page says only some). UNVERIFIED which.
- Processors (docs latency, run time without queue; price per 1,000 runs): `lite` 10 s–2 min, $5; `base`
  15 s–3 min, $10; `core` 60 s–5 min, $25; `pro` 2–10 min, $100; `ultra` 3–25 min, $300; larger `ultra2x`
  to `ultra8x` up to 2 h, $600–$2,400. The pricing page gives shorter ranges for some processors.
- Always asynchronous. The processor guide points latency-sensitive callers to the Responses API.
- Related, cheaper surfaces: Parallel Search `POST /v1/search` returns `results[] {url, title,
  publish_date, excerpts[]}` ranked by relevance, 200 ms–3 s, $1–5 per 1k requests, no synthesis.
  The Responses API (`model: "parallel"`) lists each page read as an `open_page` item in `web_search_call`
  output, the only hosted surface I found that exposes pages read in the final response.
- Free tier: none stated on the pricing page (UNVERIFIED).

### 3.4 Summary of read vs returned

| | Search step | Text of pages returned | Answer text | Sub-queries visible |
|---|---|---|---|---|
| Tavily Research | server side | no | report with citations | only in the SSE stream |
| Exa deep | server side | opt-in `contents` | `output.content` | no (`additionalQueries` is input) |
| Exa Agent | server side | no | `output.text` | not checked |
| Parallel Task | server side | `excerpts` of cited pages | `output.content` | in SSE `progress_msg` events (not inspected in detail) |
| Parallel Search | server side | `excerpts[]` per result | none | n/a |

All three research surfaces need a key and bill per call, so they have no keyless Fallback. The map already
lists them as out of scope; this table is for the output shapes only.

## 4. What open-source loops read and return

All four loops below were read at the pinned commits in §2. Line numbers were not captured; names are
functions or files.

| | GPT Researcher | Open Deep Research | dzhng/deep-research | STORM (retriever only) |
|---|---|---|---|---|
| Language | Python | Python (LangGraph) | TypeScript | Python |
| Sub-queries | LLM, `MAX_ITERATIONS` default 3, plus the original query | LLM supervisor delegates topics, up to 5 concurrent | LLM, `breadth` queries per level, halved per level (`Math.ceil(breadth / 2)`) | not read |
| Search | retriever of choice, 5 results per query (`MAX_SEARCH_RESULTS_PER_QUERY`) | Tavily with `include_raw_content=True`, 5 per query | Firecrawl search, `limit: 5`, markdown pages | vector store (Qdrant) top-k |
| What is read | scraped full pages (default scraper `bs`) | Tavily raw page text, first 50,000 chars | Firecrawl markdown, `trimPrompt(content, 25_000)` | stored snippets |
| Reduction step | embedding cosine filter on 1000-char chunks, no LLM | LLM summary per page, LLM compression per researcher | LLM per search: up to 3 "learnings" | none |
| Non-LLM ranking | yes (embeddings) | none; exact-URL dedup only | none; `Set` dedup of strings | embedding top-k |
| Returned | `context` string, set of visited URLs | `final_report`, `raw_notes`, `notes` | `{learnings[], visitedUrls[]}` and a report with `## Sources` | `[{description, snippets[], title, url}]` |

### 4.1 GPT Researcher (S4)

- Sub-queries: `plan_research` runs one search on the original query, then `generate_sub_queries` asks a
  strategic LLM "Write {max_iterations} search queries to research the following task" and parses JSON.
  The prompt forbids search operators ("Do not use search operator syntax such as site:, filetype: …").
  The original query is appended, so a run uses up to 4 queries (`researcher.py`, `sub_queries.append(query)`).
- Retrieval: results with `raw_content` or `body` over 100 characters are kept as is. Other URLs are
  scraped. The URL list goes through `random.shuffle` (`researcher.py` line 808), so order is
  non-deterministic.
- Non-LLM passage selection (`context/compression.py`, `ContextCompressor`):

  ```python
  splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=100)
  relevance_filter = EmbeddingsFilter(embeddings=self.embeddings,
                                      similarity_threshold=self.similarity_threshold)
  ```

  Below `COMPRESSION_THRESHOLD` (8000 characters total) and with no more documents than `max_results`,
  pages pass through unfiltered. Above it, every chunk at or over the similarity threshold is kept, not a
  fixed top-k. The threshold is `0.35` in `compression.py` (read from `SIMILARITY_THRESHOLD` env) and `0.42`
  in `config/variables/default.py`. Which one applies at run time is UNVERIFIED. The embedding model is a
  network or local dependency, so this path is not keyless by default.
- Output: a context string per Sub-query joined with spaces; `get_source_urls()` returns
  `list(visited_urls)` of a set, so the order is unstable. `visited_urls` is updated before scraping, so a
  failed scrape still counts as visited.
- MCP server `gptr-mcp` (S4): `deep_research(query)` returns `{research_id, query, source_count, context,
  sources: [{title, url, content_length}], source_urls}`; `quick_search`, `write_report`,
  `get_research_sources`, `get_research_context` are separate tools.

### 4.2 Open Deep Research (S5)

- Graph: `clarify_with_user` → `write_research_brief` → `research_supervisor` (supervisor and researcher
  subgraphs) → `final_report_generation`. Defaults: `max_concurrent_research_units=5`,
  `max_researcher_iterations=6`, `max_react_tool_calls=10`.
- `tavily_search(queries[], max_results=5)`: runs the queries in parallel with `include_raw_content=True`,
  dedups by exact URL (`unique_results[url]`, first query wins), then calls `summarize_webpage` once per
  result on `raw_content[:50000]`. The tool returns `--- SOURCE i: {title} ---`, `URL:`, `SUMMARY:` with
  `<summary>` and `<key_excerpts>`. On a summarizer timeout (60 s) or error it returns the truncated raw page.
- Per-researcher `compress_research` is one more LLM call over the whole transcript; the final report is a
  third. The page-summary calls scale with the number of unique URLs, not with the number of queries.
- Output state: `final_report`, `notes`, `raw_notes`. `raw_notes` is accumulated and never read by the
  final-report step.
- A code smell to know about if the code is reused as a reference: `if is_token_limit_exceeded(e, …) or
  True:` in `supervisor_tools` (`deep_researcher.py` line 334) ends research on any error.

### 4.3 dzhng/deep-research (S6)

- Sub-queries come from `generateSerpQueries` (LLM, schema `{queries: [{query, researchGoal}]}`).
- Each search: `firecrawl.search(q, {timeout: 15000, limit: 5, scrapeOptions: {formats: ['markdown']}})`,
  concurrency from `p-limit`.
- One LLM call per search reads all page markdown (trimmed to 25,000 characters each) and returns up to 3
  `learnings` and follow-up questions. Page text is discarded afterwards.
- The recursion halves breadth each level. Failed branches return `{learnings: [], visitedUrls: []}` and
  vanish from the output. The README states a goal of under 500 lines.
- Output: `{learnings: string[], visitedUrls: string[]}`. `visitedUrls` are search hits, including pages
  never scraped successfully.

### 4.4 STORM (S6, retriever only)

`VectorRM.forward` calls `qdrant.similarity_search_with_score(query, k=self.k)` per query and returns
`{description, snippets[], title, url}`. No threshold and no dedup across queries. The rest of STORM (outline
and article generation) was not read.

### 4.5 Patterns across the five

- Sub-query count is small and fixed: 3 (+1 original), `breadth` set by the caller, or up to 5 concurrent
  units. No one issues more than about 5 per level.
- The reduction step (what to keep from a page) is the part with LLM calls in 3 of 4 tools. The one
  non-LLM step is cosine filtering with embeddings, which needs an embedding model.
- Exact-string URL dedup is the only dedup in any of them. None does near-duplicate removal, domain caps or
  MMR in the code I read.
- Returned shape in every case is text (context, learnings, report) plus a URL list; none returns ranked
  Passages with per-Passage URL and date.

## 5. Measured: chunk, score, rank on three pages

Code: Appendix A (42 lines for the tokenizer, chunker and BM25; Appendix B adds 24 lines for dedup, MMR and
the per-domain cap).

### 5.1 Chunker

Rules: split the Markdown on blank lines (fenced code blocks stay whole); keep the heading trail as
metadata; drop image-only blocks and blocks under 40 characters; strip link and image syntax, `[^n]`
footnote markers and emphasis marks from the text; pack sentences into chunks of at most 400 characters; hard-split
a sentence longer than 400 characters at whitespace.

| Page | Markdown chars | Chunks | Mean length | Longest | Time |
|---|---|---|---|---|---|
| `wiki` | 11,278 | 30 | 222 | 388 | 0.54 ms |
| `elastic` | 15,565 | 44 | 231 | 399 | 1.25 ms |
| `lucene` | 9,464 | 51 | 95 | 372 | 0.44 ms |
| `robertson` (PDF text, no blank lines) | 99,838 | 264 | not recorded | 399 | 6.2 ms |

- A first version without the footnote strip and the hard split gave a chunk of 800 characters and
  `[^4]` markers inside Passages. Both are fixed in Appendix A. The chunker has no handling for tables
  (`|` is stripped, so a table row becomes a run of cell text; one `elastic` chunk is the JSON of an
  Elasticsearch bulk request) or for lists beyond keeping each as one block.
- The PDF has no blank lines, so the whole text is one block and chunks come from sentence splitting alone.
  The sentence regex splits on `.`, so `e.g.`, `Fig. 3` and decimals cut sentences in the wrong place.
  Not measured how often.
- The `lucene` page repeats each method description in a summary and a detail section, which produced
  duplicate chunks (§5.3).

### 5.2 BM25 over the pooled chunks

Settings: `k1 = 1.2`, `b = 0.75` (the defaults in S11: Elasticsearch "The default value is 1.2" and "0.75";
Lucene `BM25Similarity()` "k1 = 1.2, b = 0.75"). IDF is `ln(1 + (N - n + 0.5)/(n + 0.5))`. Tokens are
lowercase letters and digits, a 40-word stopword list, and a crude suffix strip (not Porter). Heading trail
text is scored with the chunk. Document frequencies are computed over the pooled chunks of the call.

Time for 125 chunks: median 0.94 ms (p95 1.14 ms) including tokenizing. For 1,049 chunks: 12 ms.

Q1 "How do the k1 and b parameters affect BM25 term frequency saturation and document length normalization?"
(my judgement on relevance):

| Rank | Page | Chunk start | On topic |
|---|---|---|---|
| 1 | `lucene` | "k1 - Controls non-linear term frequency normalization (saturation)." | yes |
| 2 | `lucene` | same text (duplicate) | yes, duplicate |
| 3 | `elastic` | "…2. k1 is a variable which helps determine term frequency saturation characteristics…" | yes |
| 4 | `wiki` | "BM25F … is a modification of BM25 in which the document is considered to be composed from several fields…" | partly |
| 5 | `wiki` | "BM25+ was developed to address one deficiency … lower-bounded" | partly |

Q2 "Who developed Okapi BM25 and where was it first implemented?": rank 1 `wiki` "The fuller name, Okapi
BM25, includes the name of the first system to use it, which was the Okapi information retrieval system"
(on topic). The chunk with "developed in the 1970s and 1980s by Stephen E. Robertson, Karen Spärck Jones"
ranked 2. Ranks 3–5 were off the question (BM25+, an Elasticsearch worked example). With the keyword form
"Okapi BM25 history developed by Robertson Spärck Jones" the same chunk ranked 1.

Q3 "What is the difference between BM25 and TF-IDF?": rank 1 `elastic` "there's a 'big' difference between
the top-scoring documents and the lower scoring documents…" is off the question; it matched on the word
"difference". Ranks 2–4 were about `tf` curves and TF/IDF comparisons and are on or near topic. The word
"difference" is not in the stopword list, and it carries no topic signal in this question.

Ablations on Q1 (top 3 unchanged unless stated): no stemming: same; no heading text: same; `k1 = 2`: same;
`b = 0.3`: the `elastic` chunk moves from rank 3 to rank 1. One question, three pages: this shows the ranking
is not sensitive to those settings here, and nothing more.

`robertson` PDF, query "What is term frequency saturation in BM25 and how does document length
normalisation work?": 264 chunks, chunk 6.2 ms, BM25 6.1 ms. Ranks 1 and 2 are about document-length
normalisation (`b = 1`, `avdl`), rank 4 mentions saturation. The chunk that defines saturation ("any one
term's contribution to the document score cannot exceed a saturation point", S7 §3.4.2) was not in the top 4
(its rank was not looked up).

What this shows: BM25 on 400-character chunks finds chunks that contain the question's content words, and it
finds them fast. It does not find "the answer" when the answer chunk lacks those words (Q2, Q3), and it
rewards short chunks that restate a term (Q1 ranks 1 and 2). The top 5 are not checked against a gold set.

### 5.3 Near-duplicates

Methods compared (own code, Appendix B): (a) exact Jaccard over 32-bit FNV hashes of word 3-shingles
(shingling per S8); (b) 64-bit simhash over word unigrams and bigrams, Hamming distance ≤ 3 (S9 reports
"64-bit simhash fingerprints and k = 3 are reasonable" for 8 billion pages).

| Test | Jaccard ≥ 0.6 | Simhash d ≤ 3 |
|---|---|---|
| Q1 top 20 (125 chunks) | keeps 19 (0.32 ms) | keeps 19 (1.36 ms) |
| all 7,750 chunk pairs | 11 duplicate pairs (2.76 ms) | 7 duplicate pairs, all among the Jaccard 11 (2.74 ms) |
| 30 synthetic pages, all 818 scored chunks | keeps 507 (86 ms) | keeps 629 (89 ms) |
| fingerprints for 1,049 chunks | 9 ms | 51 ms (BigInt) |

The synthetic set is 10 copies of each of the three pages with a deterministic 10% of words dropped. It
tests speed only, not accuracy. A dropped word breaks three 3-shingles, so two such copies share fewer than
60% of their shingles, which is why Jaccard at 0.6 keeps more of them than a lower threshold would. The
threshold is a free parameter in both methods; the two disagree at the values used here.

Real chunks of about 40 tokens are short for simhash, which is built for whole documents (S9). `simhash-js`
(the dependency tested) returned a 32-bit number and a similarity of 0.39 for two sentences that differ in
one word and 0.29 for two unrelated sentences, so on short text it separates poorly. One pair, not a study.

Exact URL dedup already exists in this repo: `canonicalUrlKey` in `src/engines/shared.ts` lowercases the
host, drops default ports and a trailing slash, and keeps the query string (S13). It does not merge
`/page` with `/page?utm_source=x`, or `http` with `https`.

### 5.4 Diversity

- MMR (S10): select the item maximising `λ · Sim1(item, query) − (1 − λ) · max Sim2(item, selected)`.
  With `λ = 0.7`, relevance scaled by the top score, and Sim2 as Jaccard over word sets, 5 selections from
  the top 20 took 0.11–0.23 ms. On Q1 the page mix of the top 5 changed from `lucene, lucene, elastic, wiki,
  wiki` to `lucene, elastic, wiki, wiki, lucene` (the duplicate left rank 2). On Q2 it did not change. On Q3
  it moved the `wiki` chunk from rank 3 to rank 2. MMR needs a similarity function, so it needs either
  token sets (used here) or vectors.
- Per-domain cap: keep rank order, drop items past `n` per host. About 5 lines. On Q1 with cap 2 over the
  top 20 the first 6 were `lucene, lucene, elastic, wiki, wiki, elastic`. With three pages and three
  hosts the effect is small; the test does not show the effect on a result set where one host dominates.
- Neither was found as a small npm package. I searched by name only (`mmr`, `maximal marginal relevance`
  were not run through a package listing); treat that as "not found", not "does not exist".

### 5.5 Libraries for BM25 (same 125 chunks, Q1)

| Package | Version | Licence | Install, apparent bytes | Deps | Import | Index + search, 5 results | Top-5 overlap with own BM25 (no stem, no heading) | Notes |
|---|---|---|---|---|---|---|---|---|
| (own, Appendix A) | n/a | n/a | 0 | 0 | n/a | 1.04 ms | n/a | tokenizer, stopwords, suffix strip are mine |
| `okapibm25` | 2.2.0 | MIT | 80 KiB | 0 | 2 ms | 0.54 ms | 3 of 5 | caller supplies the keyword array; "Words such as 'the' and 'is' are keywords like any other" (README) |
| `minisearch` | 7.2.0 | MIT | 807 KiB | 0 | 2 ms | 1.33 ms | 4 of 5 | "No stemming is performed, and no stop-word list" (README); BM25 parameters appear in the source (`bm25params`); prefix and fuzzy options available |
| `fast-bm25` | 0.0.7 | MIT | 29,457 KiB | `porter2`, peer `typescript` | 3 ms | 1.56 ms | 4 of 5 | npm 7+ installed `typescript@7.0.2` as a peer, which is nearly all of the install size |
| `wink-bm25-text-search` | 3.1.2 | MIT | 5,014 KiB | 10 packages incl. `wink-nlp`, a 3.8 MB model | 77 ms with `wink-nlp-utils` | 3.54 ms | not compared | needs a config, prep tasks and `consolidate()`; RSS +130 MB (noisy single reading) |
| `lunr` | 2.3.9 | MIT | 953 KiB | 0 | not run | not run | not run | last published 2023-07 |
| `flexsearch` | 0.8.212 | Apache-2.0 | 2,281 KiB | 0 | not run | not run | not run | |

Top-5 sets differ by one or two chunks because the tokenizers and tie handling differ; every library put the
`k1 - Controls non-linear term frequency normalization (saturation)` chunk first. Where `okapibm25` is
used, the caller does the tokenizing for the query and gets back document indexes and scores. Other
candidates seen in the registry and not run: `bm25` (0.1.1, depends on `lodash`), `stemmer` 2.0.1 (13 KiB,
Porter), `stopword` 3.1.5 (1,454 KiB), `snowball-stemmers`, `natural` 8.2.6 (13.8 MB, depends on `pg`,
`mongoose`, `redis`).

### 5.6 Dates

What each source offers, on the three samples:

| Source | `wiki` | `elastic` | `lucene` |
|---|---|---|---|
| defuddle `published` (S13 call, already in the result) | 2007-02-15 (page creation) | 2018-04-19 | empty |
| JSON-LD / meta `dateModified` in the HTML | 2026-11-04 | 2024-09-13 | none |
| HTTP `Last-Modified` header | 2026-11-24 | absent | 2024-02-20 |

- Only `published` is exposed by the current `extractHtmlToMarkdown`, which returns `{text, title}` and
  drops the other defuddle fields (`description`, `author`, `published`, `site`, `metaTags`…). The
  fields exist in the defuddle result of the pinned version (printed key list).
- For `wiki`, "published" is the creation date, 19 years before the modification date. A date used for
  recency filtering or display can be off by that much, depending on which field is read.
- Engine results carry `publishedDate` (`YYYY-MM-DD`, `WebResult` in `src/types.ts`) from the Exa, `exa-mcp`,
  Parallel, SearXNG and TinyFish adapters. The DuckDuckGo adapter omits it (comment in
  `src/engines/duckduckgo.ts`) and the Tavily adapter has no date mapping (`rg published src/engines/tavily.ts`
  finds nothing). In the
  expansion test (§6.1), 4 of 10 `exa-mcp` results for one variant had a date.
- `src/engines/filters.ts` already re-applies recency client-side and keeps undated results (recorded as
  `partial` in the Payload).
- Dates in the page text: `chrono-node` 2.10.3 (3,090 KiB, 0 deps) parsed 26,843 chars of `elastic` + `wiki`
  Markdown in 14.6 ms and returned 13 hits. Several were the word "Now" parsed as the current date. Raw
  4-digit year tokens in the same text: 14. Own code for `\b(19|20)\d{2}\b` finds the years with none of the
  false hits and none of the context.

## 6. Mechanical Sub-query expansion

The ticket asks for options to expand one `query` with no LLM. There is no standard library for this.
The prior art in §4 uses an LLM for every case (GPT Researcher forbids search operators in its prompt).

### 6.1 Test

One question, one Engine, one run each, 2026-12-09:
"How do the k1 and b parameters affect BM25 term frequency saturation and document length normalization?"
Seven query strings, 10 results each, through the repo's CLI (`bin/pi-research.mjs web … --engine exa-mcp
--num-results 10 --json`, existing `dist/cli.mjs` build, no repo change). `exa-mcp` is keyless. Exa's index
is neural, so keyword edits may behave differently on SearXNG or DuckDuckGo.

| Variant | Query | Overlap with A (of 10) | URLs new vs earlier variants | New hosts | Notes |
|---|---|---|---|---|---|
| A | the question verbatim | 10 | 0 | 0 | Stanford IR book, Elastic, Stanford lecture, City University, Lucene |
| B | content words only, stopwords removed | 7 | 3 | 2 | near-copy of A |
| C | quoted phrases `"BM25" "k1" "term frequency saturation"` | 4 | 6 | 6 | I picked the phrases by hand; a mechanical rule is needed (see 6.3) |
| D | `BM25 k1 b parameters 2025` | 2 | 8 | 5 | Azure and Google Cloud class docs, Lucene 9.9, a TREC run page; 4 of 10 had dates (2018, 2025 ×3) |
| E | `BM25 k1 b parameters explained` | 7 | 2 | 2 | Wikipedia and one blog added |
| F | `BM25 k1 b parameters site:github.com` | 0 | 9 | 0 | all 10 on `github.com`: Elasticsearch docs source, gensim, Vespa, a Rust file, a PR |
| G | `BM25 k1 b parameters site:arxiv.org` | 0 | 10 | 2 | all arXiv or ar5iv; papers on BM25 and IR but not on the parameters |

Total: 70 results, 48 unique URLs, 26 unique hosts. The two variants B and E cost two calls to add 5
URLs. D, F and G added 27 URLs. In my reading, F's results were source files and docs about BM25
(sometimes the exact parameter pages) and G's were about BM25 as a baseline in IR papers, mostly tangential.
That judgement is mine and was not scored.

DuckDuckGo, run first with the same variants at about 4 s spacing: the first two succeeded, the third
returned "DuckDuckGo HTTP 202 challenge page (anomaly)" (kind `blocked`) and so did every later request in
that burst. A Fan-out over Sub-queries multiplies Engine calls on a keyless Engine that blocks quickly. One
run, not a rate-limit measurement.

### 6.2 Options

| # | Option | Own code | Dependency | Measured here | Weakness |
|---|---|---|---|---|---|
| 1 | Verbatim question only | 0 | none | variant A | no recall beyond one result list |
| 2 | Strip stopwords and question words to a keyword query | about 5 lines (tokenizer in Appendix A) | none | B: 7 of 10 URLs equal to A | little new coverage; loses intent words ("difference", "who") that matter for some questions (§5.2 Q2, Q3) |
| 3 | Quote multi-word phrases or identifiers | rule for which tokens to quote, about 10 lines | none | C (hand-picked phrases): 6 new hosts | the rule is the hard part. Capitalised tokens and tokens with digits (`BM25`, `k1`) are easy to match; "term frequency saturation" is a noun phrase that needs a parser or a bigram heuristic. Quoting an over-specific phrase can return nothing on a keyword Engine |
| 4 | Append the year | about 3 lines | none | D: 8 new URLs, 5 new hosts, drifted to cloud-vendor docs | adds the year as a word, it does not filter by date. It changes ranking toward pages that print the year. Dated pages in the output were 4 of 10. For true recency the existing `recency` filter is the native way |
| 5 | Append facet words (`explained`, `tutorial`, `vs`, `example`, `benchmark`) | a template list | none | E: 2 new URLs | fixed list, not tied to the question; low yield here |
| 6 | `site:` or `domains` variants (github, arxiv, wikipedia, docs hosts) | template list; the repo has `domains` and `excludeDomains` on every Engine | none | F, G: 19 new URLs from 2 hosts | gives one host per call. Which hosts suit the question is a guess. `site:` works only on Engines that honour it (`exa-mcp` did; not tested elsewhere). The academic Providers already cover arXiv, so G overlaps with `sources` |
| 7 | Entity extraction (capitalised runs, acronyms, quoted strings) then one Sub-query per entity | about 15 lines of regex | `compromise` 14.21.0 (2,969 KiB, deps `efrt`, `suffix-thumb`) or `wink-nlp` 2.4.0 (640 KiB plus a 3,825 KiB model), not run | not measured | regex finds `BM25` and `Okapi` and misses lowercase concepts; NER libraries add size and a second tokenizer, and their English-only models were not tested on this input |
| 8 | Split a compound question on "and", commas, "versus" | about 10 lines | none | not measured | "k1 and b parameters" splits into two fragments that lose each other; works for lists of distinct subjects and fails for conjoined noun phrases |
| 9 | Take terms from the first result page and add them (pseudo-relevance feedback: score terms in the first-round snippets by BM25 or TF-IDF and append the top 2–3) | about 20 lines | none | not measured; no source for this was read in this ticket | the first list's drift becomes the second query's drift; costs a serial round before the Fan-out |
| 10 | Caller supplies `queries[]` | 0 | none | n/a | the map already allows this; the model writes the Sub-queries. Exa `additionalQueries` is the same idea inside a hosted API (§3.2) |

Observations, not a choice: (a) the variants that added the most new URLs (D, F, G) were also the ones whose
results I judged most off the question, and the near-copies (B, E) added the least; (b) every option
multiplies Engine calls by the number of variants, and the DuckDuckGo block shows what that costs when
Engines are keyless; (c) no mechanical variant reads the question, so none can fix a question whose
wording differs from the pages that answer it.

## 7. What the pieces cost together

A rough sum for one `deep_research` call at the map's `standard` size, using the measured numbers: 30
unique pages read, about 330,000 Markdown characters, about 1,050 chunks.

| Step | Time | Source |
|---|---|---|
| HTML to Markdown, defuddle | 47–137 ms per page (first call per page, includes warm-up); 20–250 ms per page in `page-extraction-stack.md` §4.5 | §2 |
| Chunking | 24 ms | §5.1 |
| BM25 over all chunks | 12 ms | §5.2 |
| Shingles and Jaccard greedy dedup | 9 + 86 ms | §5.3 |
| MMR 50 → 20 | 3 ms | §5.4 |
| Process RSS at the end of the synthetic run | 74 MB (bare `node -e 0`: 39.8 MB in `page-extraction-stack.md` §4.5) | §5 |

Page download and Engine latency, which are seconds, are not part of this table and were not measured here.
The chunking, ranking, dedup and MMR steps together are about 135 ms against about 30 × 100 ms for extraction, so extraction and the
network dominate. Page extraction time scales with page size and was measured on three pages.

Constraints from the map that these numbers can be held against: Passage at most about 400 characters;
Digest default 8,000 characters, hard cap 30,000; `standard` wall clock about 60 seconds; an idle-memory
ceiling to be set after measurement.

One interface fact from this repo: `fetch_page` truncates `content` at `maxChars` (default 20,000, maximum
100,000, `src/tools/fetch-page.ts`). A page longer than that loses its tail before any chunking if
Passages are cut from the tool output. The `robertson` PDF text is 99,838 characters, just under the
maximum. Whether `deep_research` calls the extraction function directly is not something this note covers.

## 8. What could not be verified

- **Sample size.** Three HTML pages and one PDF, one question each for the main run, all on the topic of BM25
  (a topic I know, which helped the relevance judgements and also biases them). The relevance judgements
  are mine. There is no gold set, no recall or precision number, and no second rater.
- **Page types.** No forum, news, paywalled, JavaScript-rendered, non-English or very long page was chunked.
  `fetch_page` can return a thin page for JavaScript-only sites (`thin` in its Payload).
- **Tokenizer.** The stopword list and suffix strip are mine. Porter or Snowball stemming, and non-English
  tokenization, were not tried (`stemmer` and `snowball-stemmers` were listed, not run).
- **BM25 libraries.** `lunr`, `flexsearch` were installed for size only. `okapibm25` and `minisearch` were
  run once with my tokens or their defaults; their scoring variants (BM25 vs BM25+) were not compared with
  the formula in S7. Memory deltas are single noisy RSS readings.
- **Embeddings.** No embedding-based ranking was run. GPT Researcher's embedding filter is described from
  its code; its LangChain `EmbeddingsFilter` source, the cosine definition, and the effective threshold
  (0.35 vs 0.42) were not read.
- **Near-duplicate accuracy.** Only speed on synthetic copies, and agreement between two methods on 125
  chunks. No labelled duplicate set. Simhash on 40-token chunks was not evaluated beyond one pair.
- **Sub-query expansion.** One question, one Engine (`exa-mcp`), one run per variant, one date. Whether the
  variants add coverage on SearXNG, DuckDuckGo, Tavily or Parallel, and on non-technical questions, is not
  known. The quoted-phrase variant used hand-picked phrases. Options 7, 8 and 9 were not run. Relevance of the
  new URLs was judged by title, not by reading the pages.
- **Hosted APIs.** I made no calls to Tavily Research, Exa deep or Parallel Task. Field shapes are from
  documentation, so actual payloads, latency and what `sources[]` means for Tavily are unconfirmed. SDK source
  and OpenAPI files were not read. The Parallel processor latency ranges differ between two doc pages.
- **Open-source loops.** Read at one commit each. GPT Researcher's scraper internals, `write_report`, and the
  `get_research_sources` shape; Open Deep Research's `get_notes_from_tool_calls`; dzhng's `trimPrompt` unit
  and CLI defaults were not read. `nickscamara/open-deep-research`, `LearningCircuit/local-deep-research`,
  and Jina's `node-DeepResearch` were not read. STORM's article pipeline was not read.
- **Papers.** I confirmed the papers' text for: Manku (64-bit, k = 3), Broder (w-shingling definition),
  Robertson and Zaragoza (saturation, `k1`/`b` discussion), Carbonell and Goldstein (the MMR criterion; the
  equation did not survive text extraction, so the formula in §5.4 is my transcription of the standard
  definition). Charikar's 2002 paper was not fetched (the URL tried returned 404); the simhash definition
  rests on S9 and the `simhash-js` README.
- **Integration.** Nothing was wired into `src/`, bundled, or run on Node 22. Bundle size of own code
  versus libraries was not measured with esbuild.
- **Dates.** Which defuddle field is best for recency was not tested beyond three pages.
- **Licences** were read from `package.json` `license` fields only.

## 9. Reproducing

Scratch directory `/tmp/dr-research` (not committed). In outline:

```sh
mkdir work && cd work && npm init -y && npm pkg set type=module
npm i defuddle@0.19.13 linkedom@0.18.15 unpdf@3.0.0
# curl the three pages into ../pages, then extract with the same call as src/fetch/html-markdown.ts:
#   const { document } = parseHTML(html);
#   (await Defuddle(document, url, { markdown: true })).content   // prepend "# " + title
# bm25.mjs and dedup.mjs below; run with node. Library checks: one npm install per package in its own directory.
# Sub-query test: node <repo>/bin/pi-research.mjs web "<variant>" --engine exa-mcp --num-results 10 --json
```

### Appendix A. Tokenizer, chunker and BM25 (`bm25.mjs`, 42 lines)

```js
// BM25 + chunker (measurement script, not repo code)
const STOP = new Set("a an and are as at be by for from has how in is it its of on or that the this to was what when where which who why will with do does can".split(" "));
export const tokenize = (s) => (s.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => !STOP.has(t) && t.length > 1);
export const stem = (t) => t.length > 4 ? t.replace(/(ing|edly|ed|es|s)$/, "") : t; // crude suffix strip, NOT Porter

/** Markdown -> chunks <= max chars. Blocks split on blank lines; heading trail kept as metadata. */
export function chunkMarkdown(md, max = 400) {
  const out = []; let trail = []; let inFence = false; let buf = [];
  const blocks = [];
  for (const line of md.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    if (!inFence && line.trim() === "") { if (buf.length) blocks.push(buf.join("\n")); buf = []; } else buf.push(line);
  }
  if (buf.length) blocks.push(buf.join("\n"));
  for (const b of blocks) {
    const h = /^(#{1,6})\s+(.*)/.exec(b);
    if (h) { trail = trail.slice(0, h[1].length - 1); trail[h[1].length - 1] = h[2]; continue; }
    if (/^!\[[^\]]*\]\([^)]*\)\s*$/.test(b.trim())) continue; // image-only block
    const text = b.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[\^\d+\]:?/g, " ").replace(/[*_`>|]+/g, " ").replace(/\s+/g, " ").trim();
    if (text.length < 40) continue;
    const sents = text.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [text];
    let cur = "";
    for (const s0 of sents) for (const s of (s0.length > max ? s0.match(new RegExp(`.{1,${max}}(\\s|$)`, "g")) : [s0])) { if (cur && (cur + s).length > max) { out.push({ text: cur.trim(), heading: trail.filter(Boolean).join(" > ") }); cur = ""; } cur += s; }
    if (cur.trim().length >= 40) out.push({ text: cur.trim().slice(0, max * 2), heading: trail.filter(Boolean).join(" > ") });
  }
  return out;
}

export function bm25(docs, query, { k1 = 1.2, b = 0.75, useStem = true, headingBoost = true } = {}) {
  const norm = (s) => tokenize(s).map((t) => (useStem ? stem(t) : t));
  const toks = docs.map((d) => norm(headingBoost ? `${d.heading} ${d.text}` : d.text));
  const N = docs.length, avg = toks.reduce((a, t) => a + t.length, 0) / N;
  const df = new Map();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const q = [...new Set(norm(query))];
  return docs.map((d, i) => {
    const tf = new Map(); for (const w of toks[i]) tf.set(w, (tf.get(w) ?? 0) + 1);
    let s = 0;
    for (const w of q) { const f = tf.get(w) ?? 0; if (!f) continue; const n = df.get(w); const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)); s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * toks[i].length / avg)); }
    return { ...d, score: s };
  }).sort((a, b) => b.score - a.score);
}
```

### Appendix B. Near-duplicates, MMR and domain cap (`dedup.mjs`, 24 lines)

```js
import { tokenize } from "./bm25.mjs";
// 3-word shingles -> Set of 32-bit FNV-1a hashes; exact Jaccard
export const fnv32 = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
export const shingles = (text, n = 3) => { const t = tokenize(text); const out = new Set(); for (let i = 0; i + n <= t.length; i++) out.add(fnv32(t.slice(i, i + n).join(" "))); if (!out.size) for (const w of t) out.add(fnv32(w)); return out; };
export const jaccard = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };
// 64-bit simhash over word unigrams+bigrams (Charikar 2002 / Manku 2007), BigInt
const fnv64 = (s) => { let h = 0xcbf29ce484222325n; for (let i = 0; i < s.length; i++) { h ^= BigInt(s.charCodeAt(i)); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; } return h; };
export const simhash = (text) => { const t = tokenize(text); const v = new Array(64).fill(0); const feats = t.concat(t.slice(1).map((w, i) => t[i] + " " + w)); for (const f of feats) { const h = fnv64(f); for (let i = 0; i < 64; i++) v[i] += (h >> BigInt(i)) & 1n ? 1 : -1; } let o = 0n; for (let i = 0; i < 64; i++) if (v[i] > 0) o |= 1n << BigInt(i); return o; };
export const hamming = (a, b) => { let x = a ^ b, c = 0; while (x) { x &= x - 1n; c++; } return c; };
// greedy near-dup removal keeping first (list already ranked)
export const dedupJaccard = (items, th = 0.6) => { const kept = []; for (const it of items) { it.sh ??= shingles(it.text); if (!kept.some((k) => jaccard(k.sh, it.sh) >= th)) kept.push(it); } return kept; };
export const dedupSimhash = (items, d = 3) => { const kept = []; for (const it of items) { it.sim ??= simhash(it.text); if (!kept.some((k) => hamming(k.sim, it.sim) <= d)) kept.push(it); } return kept; };
// MMR (Carbonell & Goldstein 1998): argmax lambda*rel - (1-lambda)*max sim to selected. rel min-max normalised.
export function mmr(ranked, k, lambda = 0.7, sim = (a, b) => jaccard(a.sh ??= shingles(a.text, 1), b.sh1 ??= shingles(b.text, 1))) {
  const max = ranked[0].score || 1; const left = ranked.slice(); const sel = [];
  while (sel.length < k && left.length) {
    let bi = 0, bv = -Infinity;
    left.forEach((c, i) => { const m = sel.length ? Math.max(...sel.map((s) => sim(c, s))) : 0; const v = lambda * (c.score / max) - (1 - lambda) * m; if (v > bv) { bv = v; bi = i; } });
    sel.push(left.splice(bi, 1)[0]);
  }
  return sel;
}
// per-domain cap, keeps rank order
export const domainCap = (items, cap = 2) => { const n = new Map(); return items.filter((i) => { const c = (n.get(i.domain) ?? 0) + 1; n.set(i.domain, c); return c <= cap; }); };
```
