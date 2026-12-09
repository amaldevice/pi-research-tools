# deep_research returns a Digest of Passages, bounded in both channels

`deep_research` takes a `query`, optional caller-supplied `queries` (at most 8), `depth`, `sources`, `maxChars`, and the `search_web` filters. It returns ranked Passages, never page text, and the Payload and the Rendering each carry the whole Digest within `maxChars` (default 8,000, maximum 30,000). MCP clients show different channels (Codex shows only `structuredContent`, pi shows `content` first), so neither channel may depend on the other. The tool takes no `engine` and no `numResults`: `depth` decides how much work runs.

## Considered Options

- **Rendering carries the Digest, Payload carries only metadata**: rejected. A client that shows only `structuredContent` would lose the evidence.
- **Return fetched page text and let the caller filter**: rejected. It defeats the point of the tool, which is to keep unused text out of context.
- **A per-Passage URL and title**: rejected. A page with three Passages would repeat the same URL and title three times. The Payload keeps `sources[]` and each Passage points to one by number.
- **Scores in the Payload**: rejected. Rank is the array order, and a BM25 score is meaningless to a model.

## Consequences

- When the cap is exceeded the lowest-ranked Passages are dropped whole, `truncated` is set and `droppedPassages` is counted. A Passage is never cut mid-sentence to fit.
- `partial` is set, and shown in the Rendering header, whenever the deadline hit or any Engine, Provider or page failed but at least one Passage came back. `isError` is only for nothing gathered plus a failure, with the ADR 0004 error-kind ranking for the headline.
- Progress is reported through the host's update hook as one line per phase and never enters the Payload.
- `fetch_page` stays the only drill-down path, so its address checks and size caps cover every page `deep_research` reads.
