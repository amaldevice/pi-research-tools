# pi-research-tools

Academic research tools for pi, hidden behind codemode. This glossary fixes the vocabulary the
output contract and the provider code depend on.

## Language

**Paper**:
The normalized record every provider maps into: title, authors, venue, year, DOI, arXiv id,
abstract, PDF URL.
_Avoid_: Result, item, hit, document

**Provider**:
One upstream academic source — arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA, IEEE.
_Avoid_: Source, backend, API

**Engine**:
One web search service that answers a query with pages, such as Tavily, Exa, SearXNG, or DuckDuckGo. Distinct from a Provider, which is academic.
_Avoid_: Provider (for web search), backend, search API

**Fallback**:
Moving to the next Engine after one fails or answers empty. Sequential and never silent, unlike a Fan-out.
_Avoid_: Failover, retry, Partial failure

**Fan-out**:
Querying every provider at once and merging the responses into one list.
_Avoid_: Aggregation, search-all

**Sub-query**:
One search a `deep_research` call runs, either supplied by the caller or expanded mechanically from the question.
_Avoid_: Variant, facet, query (alone)

**Passage**:
An excerpt of at most about 400 characters kept as evidence, with the source it came from.
_Avoid_: Snippet (that is a `search_web` result field), chunk, quote

**Digest**:
The bounded, cited answer one `deep_research` call returns: ranked Passages grouped by source.
_Avoid_: Report, summary, answer

**Snowball**:
Walking from one seed paper to its references and to the works that cite it.
_Avoid_: Citation graph, expansion, crawl

**Rendering**:
The `content` channel: markdown written for a model or a human to read.
_Avoid_: Output, text, response

**Payload**:
The `structuredContent` channel: the JSON a codemode script receives instead of the rendering.
_Avoid_: Data, result object, details

**Partial failure**:
A fan-out where at least one provider failed and at least one returned papers. Never silent.
_Avoid_: Degraded mode, soft error

**Tool surface**:
The set of tools declared to the model. Research tools are deliberately absent from it.
_Avoid_: Toolset, registry
