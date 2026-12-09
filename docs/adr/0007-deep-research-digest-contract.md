# deep_research returns a Digest of Passages, bounded in both channels

`deep_research` takes a `query`, optional caller-supplied `queries` (at most 8), `depth`, `sources`, `maxChars`, and the `search_web` filters. It returns ranked Passages, never page text, and the Payload and the Rendering each carry the whole Digest within `maxChars` (default 8,000, maximum 30,000). MCP clients show different channels (Codex shows only `structuredContent`, pi shows `content` first), so neither channel may depend on the other. The tool takes no `engine` and no `numResults`: `depth` decides how much work runs.

## Considered Options

- **Rendering carries the Digest, Payload carries only metadata**: rejected. A client that shows only `structuredContent` would lose the evidence.
- **Return fetched page text and let the caller filter**: rejected. It defeats the point of the tool, which is to keep unused text out of context.
- **A per-Passage URL and title**: rejected. A page with three Passages would repeat the same URL and title three times. The Payload keeps `sources[]` and each Passage points to one by number.
- **Scores in the Payload**: rejected. Rank is the array order, and a BM25 score is meaningless to a model.

## Consequences

- When the cap is exceeded the lowest-ranked Passages are dropped whole, `truncated` is set and `droppedPassages` is counted. A Passage is never cut mid-sentence to fit.
- `partial` is set, and shown in the Rendering header, only when the deadline hit, a Sub-query got no answer from any Engine or Provider, a whole side degraded (for academic: fewer than 3 Providers answered and fewer than 3 Papers, or the call threw), or reading stopped for time. A Fallback to another Engine, one Provider timing out, and individual blocked or oversize pages do not set it, because a Fallback is not a Partial failure. They are still listed in `errors[]` and `sources[].status`. At least one Passage must have come back; `isError` is only for nothing gathered plus a failure, with the ADR 0004 error-kind ranking for the headline.
- Progress is reported through the host's update hook as one line per phase and never enters the Payload.
- `fetch_page` stays the only drill-down path, so its address checks and size caps cover every page `deep_research` reads.
- Academic sources (`kind: "academic"`) carry `authors` (first three), `venue`, `year`, `doi`, `arxivId` and `providers` in place of `engine`, and use source status `abstract`. A Paper is read through its full abstract only, never its PDF. A Paper with no abstract gives no Passage and counts as skipped.
- Web and academic Passages share one ranking, with at most 6 of the 12 Passages from either kind when both are present. `domains` and `excludeDomains` apply to web sources only, and `recency` applies to Papers by `year`; the Payload `filters` field says so.
