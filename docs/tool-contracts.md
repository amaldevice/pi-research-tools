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
- web_search             → tools.web_search({ query: "..." })
- fetch_content          → tools.fetch_content({ url: "..." })
- get_search_content     → tools.get_search_content({ ... })
- source_check           → tools.source_check({ ... })
```

`content` for every data tool renders at most 10 papers as `### N. title` / `URL:` / snippet, and
appends one line per entry in `errors`. `structuredContent` carries all fields regardless.
