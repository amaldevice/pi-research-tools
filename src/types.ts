import { Type, type Static } from "typebox";

/** The normalized record every provider maps into and every tool returns. */
export const Paper = Type.Object({
  title: Type.String(),
  url: Type.String({ description: "DOI link when known, otherwise the provider page." }),
  doi: Type.Optional(Type.String({ description: "Bare DOI, no https://doi.org/ prefix." })),
  arxivId: Type.Optional(Type.String({ description: "Bare id, no version suffix." })),
  authors: Type.Array(Type.String(), { description: "Display names, in order." }),
  venue: Type.Optional(Type.String()),
  year: Type.Optional(Type.Number()),
  abstract: Type.Optional(
    Type.String({ description: "Cut at 400 chars in search; full in detail." }),
  ),
  abstractTruncated: Type.Optional(Type.Boolean()),
  pdfUrl: Type.Optional(Type.String({ description: "Direct PDF link, only when open." })),
  citationCount: Type.Optional(Type.Number({ description: "OpenAlex only." })),
  providers: Type.Array(Type.String(), { description: "Every provider that contributed a field." }),
  score: Type.Optional(Type.Number({ description: "Relevance score from the primary provider." })),
});
export type Paper = Static<typeof Paper>;

export const ProviderError = Type.Object({
  provider: Type.String(),
  message: Type.String(),
});
export type ProviderError = Static<typeof ProviderError>;

/** Payload returned by academic_search; also its declared outputSchema. */
export const AcademicSearchPayload = Type.Object({
  query: Type.String(),
  providers: Type.Array(Type.String(), {
    description: "Providers that answered with at least one paper.",
  }),
  results: Type.Array(Paper),
  errors: Type.Array(ProviderError),
});
export type AcademicSearchPayload = Static<typeof AcademicSearchPayload>;

/** A HuggingFace model, dataset or space returned by hf_search. */
export const HfRepo = Type.Object({
  id: Type.String({ description: "e.g. 'Qwen/Qwen3.8-27B'." }),
  type: Type.String({ description: "model | dataset | space" }),
  downloads: Type.Optional(Type.Number()),
  likes: Type.Optional(Type.Number()),
  pipelineTag: Type.Optional(Type.String()),
  library: Type.Optional(Type.String()),
  lastModified: Type.Optional(Type.String({ description: "ISO 8601." })),
  license: Type.Optional(Type.String({ description: "Harvested from tags[], e.g. 'apache-2.0'." })),
  baseModel: Type.Optional(
    Type.String({ description: "Harvested from tags[], e.g. 'Qwen/Qwen3.8-27B'." }),
  ),
  gated: Type.Boolean(),
});
export type HfRepo = Static<typeof HfRepo>;

// Legacy shapes, still used by providers not yet migrated to Paper (#16/#17).
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
  score?: number;
}

export interface SearchResponse {
  provider: string;
  query: string;
  results: SearchResult[];
  answer?: string;
  error?: string;
}

export interface FetchResult {
  url: string;
  title: string;
  content: string;
  contentType: "markdown" | "text";
  error?: string;
}

/** Payload returned by fetch_page; also its declared outputSchema (spec #60). */
export const FetchPagePayload = Type.Object({
  url: Type.String(),
  finalUrl: Type.String({ description: "Final URL after redirects." }),
  title: Type.String(),
  content: Type.String(),
  contentType: Type.String({ description: "Normalized media type of the response." }),
  truncated: Type.Boolean(),
  totalChars: Type.Number({
    description: "Length of the full extracted text, before the maxChars cut.",
  }),
  thin: Type.Boolean({ description: "True when a 2xx page extracted to under 200 characters." }),
  strategy: Type.Union([Type.Literal("http"), Type.Literal("browser")]),
  provenance: Type.Literal("untrusted_web_data"),
});
export type FetchPagePayload = Static<typeof FetchPagePayload>;

export type RecencyFilter = "day" | "week" | "month" | "year";

/** How a web search Engine signalled a failure (#60). Each Engine adapter maps its own signals to a kind. */
export const ENGINE_ERROR_KINDS = [
  "auth",
  "config",
  "quota",
  "rate_limit",
  "blocked",
  "transient",
  "network",
] as const;
export type EngineErrorKind = (typeof ENGINE_ERROR_KINDS)[number];

/** One web result from search_web. Snippets are cut at 600 chars by the tool. */
export const WebResult = Type.Object({
  title: Type.String(),
  url: Type.String(),
  snippet: Type.String(),
  engine: Type.String(),
  publishedDate: Type.Optional(Type.String({ description: "YYYY-MM-DD when known." })),
});
export type WebResult = Static<typeof WebResult>;

const engineErrorKind = Type.Union([
  Type.Literal("auth"),
  Type.Literal("config"),
  Type.Literal("quota"),
  Type.Literal("rate_limit"),
  Type.Literal("blocked"),
  Type.Literal("transient"),
  Type.Literal("network"),
]);

/** One Engine that failed before the answer (or, on total failure, every Engine that was tried). */
export const FallbackEntry = Type.Object({
  engine: Type.String(),
  kind: engineErrorKind,
  message: Type.String(),
});
export type FallbackEntry = Static<typeof FallbackEntry>;

export const WebSearchFilters = Type.Object({
  domains: Type.Union([Type.Literal("native"), Type.Literal("client"), Type.Literal("none")]),
  recency: Type.Union([
    Type.Literal("native"),
    Type.Literal("client"),
    Type.Literal("partial"),
    Type.Literal("none"),
  ]),
});
export type WebSearchFilters = Static<typeof WebSearchFilters>;

/** One search a deep_research call runs (glossary: Sub-query); origin is caller or expanded. */
export const DeepSubQuery = Type.Object({
  text: Type.String(),
  origin: Type.Union([Type.Literal("caller"), Type.Literal("expanded")]),
});
export type DeepSubQuery = Static<typeof DeepSubQuery>;

/** An excerpt kept as evidence (glossary: Passage). Array order is the rank; no scores. */
export const DeepPassage = Type.Object({
  text: Type.String(),
  source: Type.Number({ description: "Number of the source in sources[]." }),
  heading: Type.Optional(Type.String({ description: "Heading trail nearest the Passage." })),
  date: Type.Optional(Type.String({ description: "YYYY-MM-DD when the source is dated." })),
});
export type DeepPassage = Static<typeof DeepPassage>;

/** One source listed in a Digest: a web page, or an academic Paper read through its abstract (#115). */
export const DeepSource = Type.Object({
  number: Type.Number(),
  url: Type.String(),
  title: Type.String(),
  kind: Type.Union([Type.Literal("web"), Type.Literal("academic")]),
  engine: Type.Optional(
    Type.String({ description: "Web sources only; academic sources carry providers instead." }),
  ),
  status: Type.Union([
    Type.Literal("read"),
    Type.Literal("snippet"),
    Type.Literal("failed"),
    Type.Literal("abstract"),
  ]),
  snippet: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
  authors: Type.Optional(
    Type.Array(Type.String(), { description: "Academic sources only: first three authors." }),
  ),
  venue: Type.Optional(Type.String({ description: "Academic sources only." })),
  year: Type.Optional(Type.Number({ description: "Academic sources only." })),
  doi: Type.Optional(Type.String({ description: "Academic sources only: bare DOI." })),
  arxivId: Type.Optional(Type.String({ description: "Academic sources only: bare arXiv id." })),
  providers: Type.Optional(
    Type.Array(Type.String(), { description: "Academic sources only: contributing Providers." }),
  ),
});
export type DeepSource = Static<typeof DeepSource>;

/** One skipped page example in the Digest's skipped summary. */
export const DeepSkippedExample = Type.Object({
  url: Type.String(),
  title: Type.String(),
  reason: Type.String(),
});
export type DeepSkippedExample = Static<typeof DeepSkippedExample>;

/** One deduplicated error in a Digest (ADR 0004 kinds), with a hint per Engine. */
export const DeepError = Type.Object({
  engine: Type.Optional(Type.String()),
  kind: Type.String(),
  message: Type.String(),
  hint: Type.Optional(Type.String()),
});
export type DeepError = Static<typeof DeepError>;

/** Counters describing how a Digest was produced. */
export const DeepStats = Type.Object({
  subQueries: Type.Number(),
  pagesAttempted: Type.Number(),
  pagesRead: Type.Number(),
  passages: Type.Number(),
  durationMs: Type.Number(),
});
export type DeepStats = Static<typeof DeepStats>;

/**
 * Payload returned by deep_research (the Digest, ADR 0007); also its declared
 * outputSchema. `sources` is the numbered source list each Passage points to;
 * `sourceKinds` names the requested kinds (selection travels here because
 * `sources` names the source list, per the #110 conflict note).
 */
export const DeepResearchPayload = Type.Object({
  query: Type.String(),
  subQueries: Type.Array(DeepSubQuery),
  depth: Type.Union([Type.Literal("quick"), Type.Literal("standard"), Type.Literal("deep")]),
  sourceKinds: Type.Array(Type.Union([Type.Literal("web"), Type.Literal("academic")])),
  passages: Type.Array(DeepPassage),
  sources: Type.Array(DeepSource),
  skipped: Type.Object({
    count: Type.Number(),
    examples: Type.Array(DeepSkippedExample),
  }),
  partial: Type.Boolean(),
  partialReason: Type.Optional(Type.String()),
  errors: Type.Array(DeepError),
  errorCount: Type.Number({ description: "Total deduplicated errors; errors[] is capped at 5." }),
  stats: DeepStats,
  truncated: Type.Boolean(),
  droppedPassages: Type.Number(),
  filters: WebSearchFilters,
  provenance: Type.Literal("untrusted_web_data"),
});
export type DeepResearchPayload = Static<typeof DeepResearchPayload>;

/** Payload returned by search_web; also its declared outputSchema. */
export const WebSearchPayload = Type.Object({
  query: Type.String(),
  engine: Type.Union([Type.String(), Type.Null()], {
    description: "Engine that answered, or null when every Engine failed.",
  }),
  results: Type.Array(WebResult),
  fallbacks: Type.Array(FallbackEntry),
  tried: Type.Array(Type.String(), { description: "Engines tried, in order." }),
  filters: WebSearchFilters,
  provenance: Type.Literal("untrusted_web_data"),
});
export type WebSearchPayload = Static<typeof WebSearchPayload>;
