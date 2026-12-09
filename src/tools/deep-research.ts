import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import type { AgentToolUpdateCallback } from "@earendil-works/pi-coding-agent";
import type { BlockedAddressCheck } from "../fetch/http-client.js";
import { HttpStatusError } from "../fetch/http-client.js";
import {
  readFullTextPage,
  THIN_PAGE_CHARS,
  type FullTextPage,
  type ReadFullTextPageOptions,
} from "../fetch/page-read.js";
import { arxivKey, doiKey } from "../identifiers.js";
import { resolveSources, type DeepSourceKind } from "../deep-sources.js";
import { canonicalUrlKey } from "../engines/shared.js";
import { sharedPageCache, type PageCache } from "../fetch/page-cache.js";
import { UNTRUSTED_WEB_BANNER, hintFor } from "../render.js";
import {
  ENGINE_ERROR_KINDS,
  DeepResearchPayload,
  type DeepPassage,
  type DeepResearchPayload as DeepResearchPayloadType,
  type DeepSource,
  type RecencyFilter,
} from "../types.js";
import { searchWeb, type WebSearchParams } from "../web-search.js";
import { academicSearch, mergePapers, type ProviderPapers } from "../search.js";
import type { AcademicSearchPayload, Paper } from "../types.js";
import { recencyCutoff } from "../engines/filters.js";
import { messageOf } from "../errors.js";
import {
  expandQuestion,
  feedbackSubQueries,
  type DeepDepth,
  type SubQueryDraft,
} from "./deep-expansion.js";

export type { DeepResearchPayloadType as DeepResearchPayload };
export type { DeepDepth, DeepSourceKind };
export { resolveSources };

export const DEEP_DEFAULT_MAX_CHARS = 8_000;
export const DEEP_MAX_MAX_CHARS = 30_000;
const PAGE_TIMEOUT_MS = 10_000;
/** Reciprocal-rank fusion constant (standard RRF k=60; not specified by ADR 0007). */
const RRF_K = 60;
/** Search-phase concurrency is fixed at 3 (spec #107 Pipeline). */
const SEARCH_CONCURRENCY = 3;
const MAX_HOST_PAGES = 2;
const MAX_CALLER_QUERIES = 8;

/**
 * The depth table (#107 Pipeline, #111): mechanical Sub-query cap, pages read,
 * wall clock, read concurrency, PDF cap. The wall clock is enforced by #113
 * (search ≤35%, no new reads after 85%, in-flight reads abort at 100%).
 * With no caller `queries`, #112 expands the question mechanically up to
 * `subQueryCap` (deep adds its feedback round after first-round results).
 */
export const DEEP_DEPTHS: Record<
  DeepDepth,
  {
    subQueryCap: number;
    pageCap: number;
    wallClockMs: number;
    readConcurrency: number;
    pdfCap: number;
    /** Academic search calls at most, by depth (#115): 1 / 3 / 4. */
    academicCallCap: number;
  }
> = {
  quick: {
    subQueryCap: 1,
    pageCap: 6,
    wallClockMs: 20_000,
    readConcurrency: 4,
    pdfCap: 1,
    academicCallCap: 1,
  },
  standard: {
    subQueryCap: 3,
    pageCap: 15,
    wallClockMs: 60_000,
    readConcurrency: 6,
    pdfCap: 2,
    academicCallCap: 3,
  },
  deep: {
    subQueryCap: 5,
    pageCap: 30,
    wallClockMs: 120_000,
    readConcurrency: 8,
    pdfCap: 3,
    academicCallCap: 4,
  },
};

/** Papers requested per academic call (#115). */
const ACADEMIC_PAPERS_PER_CALL = 8;
/** Per-kind Passage cap when both kinds contribute candidates (#115). */
const MAX_PER_KIND_WHEN_BOTH = 6;

/** Binary/non-text URL extensions skipped at page-choice time (PDFs are capped, not skipped). */
const NON_TEXT_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "bmp",
  "tif",
  "tiff",
  "avif",
  "heic",
  "zip",
  "tar",
  "gz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "mp4",
  "webm",
  "mov",
  "avi",
  "mkv",
  "exe",
  "dll",
  "bin",
  "dmg",
  "pkg",
  "deb",
  "rpm",
  "iso",
  "img",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
]);

function urlExtension(url: string): string {
  try {
    const segment = new URL(url).pathname.split("/").pop() ?? "";
    const dot = segment.lastIndexOf(".");
    return dot > 0 ? segment.slice(dot + 1).toLowerCase() : "";
  } catch {
    return "";
  }
}

/** Run `fn` over items with at most `limit` in flight; results keep input order. */
async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  results.length = items.length;
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}
const MIN_BLOCK_CHARS = 40;
const CHUNK_CHARS = 400;
const RELEVANCE_FLOOR = 0.3;
const NEAR_DUP_JACCARD = 0.6;
const MAX_PER_PAGE = 3;
const MAX_PER_DOMAIN = 5;
const MAX_PASSAGES = 12;
const MAX_ERRORS_LISTED = 5;
const MAX_SKIPPED_EXAMPLES = 5;

export interface DeepResearchDeps {
  /** Injectable blocked-address check forwarded to page reads (tests allow loopback). */
  isBlockedAddress?: BlockedAddressCheck;
  /** Search seam; defaults to the real search_web machinery (auto Engine, Fallback). */
  searchWeb?: (params: WebSearchParams) => ReturnType<typeof searchWeb>;
  /**
   * Academic search seam (#115, signature mirrors `academicSearch` in
   * search.ts); defaults to the real fan-out (per-Provider budgets and the
   * per-process arXiv throttle live inside the Providers).
   */
  searchAcademic?: (
    query: string,
    numResults?: number,
    provider?: "auto",
    opts?: { signal?: AbortSignal },
  ) => Promise<AcademicSearchPayload>;
  /** Per-page read deadline in ms; defaults to 10s. */
  pageTimeoutMs?: number;
  /** Page-read seam; defaults to the full-text HTTP read. */
  readPage?: (url: string, options?: ReadFullTextPageOptions) => Promise<FullTextPage>;
  /**
   * Shared page cache: pages that contributed a returned Passage are stored
   * here (full extracted text + title) so a follow-up `fetch_page` costs no
   * download. Defaults to the shared singleton.
   */
  pageCache?: PageCache;
  /**
   * Injectable clock in ms; defaults to `Date.now`. Deadline timers use the
   * global `setTimeout`, so `vi.useFakeTimers()` drives both in tests.
   */
  now?: () => number;
  /**
   * Per-call wall-clock cap in ms (MCP 55s clamp, #118): the depth clock is
   * shrunk to `min(depthClockMs, cap)` so the deadline still yields a partial
   * Digest instead of an abort. Read on every execute; unset/invalid = no cap
   * (the pi surface keeps the real depth clocks).
   */
  maxWallMs?: () => number | undefined;
}

/** The host's abort reason (an `AbortError`) for a signal, or a fresh one. */
function abortReasonOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return Object.assign(new Error("aborted"), { name: "AbortError" });
}

/**
 * Race `promise` against `signal`: rejects with the signal's AbortError when
 * the signal fires, even if the underlying work ignores it (the losing
 * promise's later settlement is swallowed, never unhandled).
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  promise.catch(() => {});
  if (signal.aborted) return Promise.reject(abortReasonOf(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReasonOf(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Mirror fetch_page's maxChars convention: default when unset/invalid, clamped to the maximum. */
function effectiveMaxChars(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEEP_DEFAULT_MAX_CHARS;
  return Math.min(Math.floor(value), DEEP_MAX_MAX_CHARS);
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return url;
  }
}

interface Chunk {
  text: string;
  heading?: string;
  /** Index of the candidate page in attempted order. */
  pageIndex: number;
  order: number;
}

function splitSentences(block: string): string[] {
  return block
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Cut an over-long single unit at the last sentence boundary within the cap, else a space/char. */
function cutToChunk(text: string): string {
  if (text.length <= CHUNK_CHARS) return text;
  const head = text.slice(0, CHUNK_CHARS);
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentence > 0) return head.slice(0, sentence + 1).trim();
  const newline = head.lastIndexOf("\n");
  if (newline > 0) return head.slice(0, newline).trim();
  const space = head.lastIndexOf(" ");
  if (space > 0) return head.slice(0, space).trim();
  return head.trim();
}

/** Pack sentences of one block into Passages of at most ~400 chars. */
function packBlock(block: string): string[] {
  const sentences = splitSentences(block.replace(/\s*\n\s*/g, " "));
  const packed: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + 1 + sentence.length > CHUNK_CHARS) {
      packed.push(current);
      current = "";
    }
    if (sentence.length > CHUNK_CHARS) {
      if (current) packed.push(current);
      packed.push(cutToChunk(sentence));
      current = "";
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) packed.push(current);
  return packed.map(cutToChunk);
}

/**
 * Chunk page Markdown into candidate Passages: blank-line blocks, fenced code kept
 * whole, the heading trail kept on each chunk, blocks under 40 chars dropped.
 * Snippet text is the only candidate for a thin page and keeps its whole text as
 * blocks without the minimum (it is already search-trimmed).
 */
function chunkText(
  text: string,
  pageIndex: number,
  orderStart: number,
  isSnippet: boolean,
): Chunk[] {
  const chunks: Chunk[] = [];
  const trail: string[] = [];
  let blockLines: string[] = [];
  let inFence = false;
  let order = orderStart;

  const flush = () => {
    const block = blockLines.join("\n").trim();
    blockLines = [];
    if (!block) return;
    const isCode = block.startsWith("```");
    if (!isSnippet && !isCode && block.length < MIN_BLOCK_CHARS) return;
    const heading = trail.length > 0 ? trail.join(" > ") : undefined;
    const pieces = isCode ? [block] : packBlock(block);
    for (const piece of pieces) {
      chunks.push({ text: cutToChunk(piece), heading, pageIndex, order: order++ });
    }
  };

  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      blockLines.push(line);
      continue;
    }
    if (!inFence) {
      const headingMatch = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line.trim());
      if (headingMatch) {
        flush();
        const level = headingMatch[1].length;
        trail.length = level - 1;
        trail[level - 1] = headingMatch[2].trim();
        continue;
      }
      if (line.trim() === "") {
        flush();
        continue;
      }
    }
    blockLines.push(line);
  }
  flush();
  return chunks;
}

// BM25/shingle tokenize (F10): deliberately NOT deep-expansion's `tokensOf` —
// this splits hyphen/underscore-joined words into separate terms, while
// `tokensOf` keeps them joined. Semantics differ, so both stay.
function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** BM25 score of each chunk against the query only (the ranking question). */
function bm25Scores(query: string, chunks: Chunk[]): number[] {
  const queryTerms = [...new Set(tokenize(query))];
  const docs = chunks.map((c) => tokenize(c.text));
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const term of new Set(doc)) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const avgdl = docs.length > 0 ? docs.reduce((sum, d) => sum + d.length, 0) / docs.length : 0;
  const k1 = 1.5;
  const b = 0.75;
  return docs.map((doc) => {
    let score = 0;
    for (const term of queryTerms) {
      const freq = doc.filter((t) => t === term).length;
      if (freq === 0) continue;
      const idf = Math.log(
        1 + (docs.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5),
      );
      const denom = freq + k1 * (1 - b + (b * doc.length) / (avgdl || 1));
      score += (idf * (freq * (k1 + 1))) / denom;
    }
    return score;
  });
}

function shingles(text: string): Set<string> {
  const words = tokenize(text);
  if (words.length < 3) return new Set(words);
  const set = new Set<string>();
  for (let i = 0; i + 3 <= words.length; i++) set.add(words.slice(i, i + 3).join(" "));
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

interface CandidateSource {
  url: string;
  title: string;
  kind: DeepSourceKind;
  engine?: string;
  status: DeepSource["status"];
  snippet?: string;
  reason?: string;
  date?: string;
  domain: string;
  // Academic (#115): first three authors, venue, year, DOI, arXiv id, Providers.
  authors?: string[];
  venue?: string;
  year?: number;
  doi?: string;
  arxivId?: string;
  providers?: string[];
  /** Paper identifiers, for web-duplicate suppression. */
  paperDoi?: string;
  paperArxivId?: string;
}

type AnySearchResult = Awaited<ReturnType<typeof searchWeb>>;

/**
 * Extract identifiers a web URL may carry: an arXiv id or a DOI in its path.
 * Patterns stay local (F9): identifiers.ts detects whole-input identifiers,
 * while this extracts ids embedded in URL paths — not cleanly reusable there.
 */
function identifiersInUrl(url: string): { doi?: string; arxivId?: string } {
  let path = url;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    // Fall back to the raw string.
  }
  const arxiv =
    /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+(?:-[a-z]+)*\/\d{7}(?:v\d+)?)/i.exec(
      url,
    )?.[1] ?? /(?:arXiv:|arXiv\/)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/i.exec(path)?.[1];
  const doiMatch = /10\.\d{4,9}\/[^\s/?#]+(?:[^\s?#]*)/.exec(path);
  return {
    ...(arxiv ? { arxivId: arxivKey(arxiv) } : {}),
    ...(doiMatch ? { doi: doiKey(doiMatch[0]) } : {}),
  };
}

const FETCH_PAGE_HINT =
  "To read a source in full, call fetch_page({ url }) with the source URL above.";

function renderDigest(
  payload: DeepResearchPayloadType,
  seconds: string,
  isError: boolean,
  opts: { domainNote?: boolean } = {},
): string {
  const lines: string[] = [UNTRUSTED_WEB_BANNER, ""];
  const headerParts = [
    `Query: ${payload.query}`,
    `depth: ${payload.depth}`,
    `Sub-queries: ${payload.subQueries.map((s) => s.text).join(", ")}`,
    `Pages read: ${payload.stats.pagesRead}`,
    `${seconds}s`,
  ];
  if (payload.partial && payload.partialReason)
    headerParts.push(`partial: ${payload.partialReason}`);
  lines.push(headerParts.join(" | "), "");
  // ADR 0007: domains/excludeDomains apply to web sources only; say so when
  // they were set while academic sources were included (#115).
  if (opts.domainNote) lines.push("Note: domain filters apply to web sources only.", "");

  if (isError) {
    const errors = payload.errors;
    const headline = errors.reduce<(typeof errors)[number] | undefined>(
      (best, e) =>
        !best ||
        ENGINE_ERROR_KINDS.indexOf(e.kind as (typeof ENGINE_ERROR_KINDS)[number]) <
          ENGINE_ERROR_KINDS.indexOf(best.kind as (typeof ENGINE_ERROR_KINDS)[number])
          ? e
          : best,
      undefined,
    );
    lines.push(
      headline
        ? `Error: ${headline.kind}${headline.engine ? ` from ${headline.engine}` : ""}: ${headline.message}`
        : "Error: nothing was gathered",
    );
    for (const e of errors) {
      lines.push(
        `[${e.engine ?? "deep_research"}] ${e.message} (${e.kind})${e.hint ? ` — ${e.hint}` : ""}`,
      );
    }
    for (const s of payload.sources.filter((src) => src.status === "failed")) {
      lines.push(`Failed: ${s.url} — ${s.reason ?? "read failed"}`);
    }
    return lines.join("\n").trim();
  }

  if (payload.passages.length === 0) {
    lines.push("No passages found.");
    lines.push("Sub-queries searched:");
    for (const sq of payload.subQueries) lines.push(`- ${sq.text}`);
    lines.push("");
    lines.push(`Not read: ${payload.skipped.count} skipped`);
    lines.push(FETCH_PAGE_HINT);
    return lines.join("\n").trim();
  }

  const bySource = new Map<number, DeepPassage[]>();
  for (const passage of payload.passages) {
    const list = bySource.get(passage.source) ?? [];
    list.push(passage);
    bySource.set(passage.source, list);
  }
  const orderedNumbers: number[] = [];
  for (const passage of payload.passages) {
    if (!orderedNumbers.includes(passage.source)) orderedNumbers.push(passage.source);
  }
  for (const number of orderedNumbers) {
    const source = payload.sources.find((s) => s.number === number);
    if (!source) continue;
    if (source.kind === "academic") {
      // #115 Rendering line: authors (year), title, venue, tag and DOI.
      const parts: string[] = [];
      if (source.authors && source.authors.length > 0) parts.push(source.authors.join(", "));
      if (source.year !== undefined) parts.push(`(${source.year})`);
      parts.push(source.title);
      if (source.venue) parts.push(source.venue);
      parts.push("[academic]");
      if (source.doi) parts.push(`DOI: ${source.doi}`);
      lines.push(`### ${source.number}. ${parts.join(", ")}`);
    } else {
      lines.push(`### ${source.number}. ${source.title}`);
    }
    lines.push(`URL: ${source.url}`);
    for (const passage of bySource.get(number) ?? []) {
      if (passage.heading) lines.push(`§ ${passage.heading}`);
      lines.push(passage.text);
    }
    lines.push("");
  }
  lines.push(`Not read: ${payload.skipped.count} skipped`);
  lines.push(FETCH_PAGE_HINT);
  return lines.join("\n").trim();
}

export function createDeepResearchTool(deps: DeepResearchDeps = {}) {
  const runSearch = deps.searchWeb ?? searchWeb;
  const runAcademic = deps.searchAcademic ?? academicSearch;
  const runRead = deps.readPage ?? readFullTextPage;
  return {
    name: "deep_research",
    label: "Deep Research",
    description:
      "Research a question through web search and academic search, returning a Digest of ranked " +
      "Passages grouped under numbered sources. depth (quick/standard/deep) sets pages read " +
      "(6/15/30); caller queries (at most 8) always run in full. sources selects web and/or " +
      "academic Papers (default both); Papers contribute abstract Passages. " +
      "The Digest is bounded by maxChars and marked as untrusted web data.",
    promptSnippet: "Deep research a question into a bounded Digest of cited Passages",
    parameters: Type.Object({
      query: Type.String({ description: "The question; Passages are scored against it" }),
      depth: Type.Optional(
        StringEnum(["quick", "standard", "deep"] as const, {
          description:
            "How much work to do: quick 6 pages, standard (default) 15 pages, deep 30 pages",
        }),
      ),
      queries: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Caller Sub-queries to search (at most 8); they always run in full regardless of depth",
        }),
      ),
      sources: Type.Optional(
        Type.Array(StringEnum(["web", "academic"] as const), {
          description:
            "Source kinds to search: web, academic, or both (default both). Domain filters apply to web only; recency applies to academic Papers by year",
        }),
      ),
      maxChars: Type.Optional(
        Type.Number({
          description: "Maximum characters of the Digest (default 8000, maximum 30000)",
        }),
      ),
      domains: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Only results from these sites (and their subdomains); scheme/www./path are stripped",
        }),
      ),
      excludeDomains: Type.Optional(
        Type.Array(Type.String(), {
          description: "Results from these sites (and subdomains) are excluded",
        }),
      ),
      recency: Type.Optional(
        StringEnum(["day", "week", "month", "year"] as const, {
          description: "Only results from the last day/week/month/year; undated results are kept",
        }),
      ),
    }),
    outputSchema: DeepResearchPayload,
    async execute(
      _toolCallId: string,
      params: {
        query: string;
        depth?: DeepDepth;
        queries?: string[];
        sources?: DeepSourceKind[] | string;
        maxChars?: number;
        domains?: string[];
        excludeDomains?: string[];
        recency?: RecencyFilter;
      },
      signal?: AbortSignal,
      onUpdate?: AgentToolUpdateCallback<Record<string, never>>,
      // MCP transport passes the arrival-anchored clamp deadline here (F2) as a
      // number; pi passes its ExtensionContext in this slot instead, so this is
      // `unknown` and narrowed below — unset on pi/CLI surfaces, where
      // `deps.maxWallMs`/the depth clock apply.
      clampDeadline?: unknown,
    ) {
      const now = deps.now ?? Date.now;
      const startedAt = now();
      // Filters this call requested, in WebSearchFilters shape (F4): used when
      // no web search ran (academic-only) so the Payload never lies "none".
      // Domain/recency are enforced client-side here (recency on Papers by
      // year), hence "client" when requested.
      const paramFilters = {
        domains:
          (params.domains?.length ?? 0) > 0 || (params.excludeDomains?.length ?? 0) > 0
            ? ("client" as const)
            : ("none" as const),
        recency: params.recency ? ("client" as const) : ("none" as const),
      };
      const maxChars = effectiveMaxChars(params.maxChars);
      const depthName: DeepDepth =
        params.depth && params.depth in DEEP_DEPTHS ? params.depth : "standard";
      const depthCfg = DEEP_DEPTHS[depthName];
      const callerQueries = (params.queries ?? []).map((q) => q.trim()).filter(Boolean);
      const sourceKinds = resolveSources(params.sources);
      const includeWeb = sourceKinds?.includes("web") ?? false;
      const includeAcademic = sourceKinds?.includes("academic") ?? false;
      const domainNote =
        includeAcademic &&
        ((params.domains?.length ?? 0) > 0 || (params.excludeDomains?.length ?? 0) > 0);
      const renderOpts = { domainNote };

      if (sourceKinds === null) {
        const payload: DeepResearchPayloadType = {
          query: params.query,
          subQueries:
            callerQueries.length > 0
              ? callerQueries.map((text) => ({ text, origin: "caller" as const }))
              : [{ text: params.query, origin: "caller" as const }],
          depth: depthName,
          sourceKinds: [],
          passages: [],
          sources: [],
          skipped: { count: 0, examples: [] },
          partial: false,
          errors: [
            {
              engine: "deep_research",
              kind: "config",
              message:
                'sources must name "web" and/or "academic" (or "both"); got ' +
                JSON.stringify(params.sources),
            },
          ],
          errorCount: 1,
          stats: {
            subQueries: Math.max(1, callerQueries.length),
            pagesAttempted: 0,
            pagesRead: 0,
            passages: 0,
            durationMs: now() - startedAt,
          },
          truncated: false,
          droppedPassages: 0,
          filters: paramFilters,
          provenance: "untrusted_web_data",
        };
        const seconds = ((now() - startedAt) / 1000).toFixed(1);
        return {
          content: [
            { type: "text" as const, text: renderDigest(payload, seconds, true, renderOpts) },
          ],
          structuredContent: payload,
          isError: true,
          details: {},
        };
      }

      if (callerQueries.length > MAX_CALLER_QUERIES) {
        const payload: DeepResearchPayloadType = {
          query: params.query,
          subQueries: callerQueries.map((text) => ({ text, origin: "caller" as const })),
          depth: depthName,
          sourceKinds,
          passages: [],
          sources: [],
          skipped: { count: 0, examples: [] },
          partial: false,
          errors: [
            {
              engine: "deep_research",
              kind: "config",
              message: `queries accepts at most ${MAX_CALLER_QUERIES} Sub-queries; got ${callerQueries.length}`,
            },
          ],
          errorCount: 1,
          stats: {
            subQueries: callerQueries.length,
            pagesAttempted: 0,
            pagesRead: 0,
            passages: 0,
            durationMs: now() - startedAt,
          },
          truncated: false,
          droppedPassages: 0,
          filters: paramFilters,
          provenance: "untrusted_web_data",
        };
        const seconds = ((now() - startedAt) / 1000).toFixed(1);
        return {
          content: [
            { type: "text" as const, text: renderDigest(payload, seconds, true, renderOpts) },
          ],
          structuredContent: payload,
          isError: true,
          details: {},
        };
      }

      // Caller Sub-queries always run in full and are never rewritten; with
      // none, the question is expanded mechanically (#112). The verbatim
      // question keeps origin "caller" (as in the #110 tracer); generated
      // forms are "expanded". Drafts carry a round for the deep feedback
      // round (and future academic exclusion) but round is not in the Payload.
      const subQueries: SubQueryDraft[] =
        callerQueries.length > 0
          ? callerQueries.map((text) => ({ text, origin: "caller" as const, round: 1 as const }))
          : expandQuestion(params.query, depthName);

      // The depth clock (#113, ADR 0007/#107 Pipeline): search ends at 35% of
      // the wall clock, no new reads start after 85%, and at 100% in-flight
      // reads abort and the Digest returns with what was gathered. Ranking
      // after that runs on already-read pages only, with no extension.
      // F1: every phase time is anchored at execute-entry `startedAt` (absolute),
      // so a slow search phase eats into the same clock instead of extending it.
      // F2: an MCP clamp deadline yields only the REMAINING budget from here, so
      // executeStart+remaining lands exactly on the arrival-anchored deadline.
      const clampRemaining =
        typeof clampDeadline === "number" && Number.isFinite(clampDeadline)
          ? clampDeadline - startedAt
          : undefined;
      const capMs = clampRemaining ?? deps.maxWallMs?.();
      const clockMs =
        typeof capMs === "number" && Number.isFinite(capMs) && capMs > 0
          ? Math.min(depthCfg.wallClockMs, capMs)
          : clampRemaining !== undefined
            ? 0
            : depthCfg.wallClockMs;
      const searchDeadlineAt = startedAt + clockMs * 0.35;
      const readStopAt = startedAt + clockMs * 0.85;
      const deadlineAt = startedAt + clockMs;
      const emitProgress = (text: string) => {
        try {
          onUpdate?.({ content: [{ type: "text", text }], details: {} });
        } catch {
          // A host update hook that throws must never fail the call.
        }
      };
      const throwIfCallerAborted = () => {
        if (signal?.aborted) throw abortReasonOf(signal);
      };
      throwIfCallerAborted();

      // One shared abort signal for the whole search phase: the caller's
      // signal, plus the search-phase deadline. It is passed into searchWeb
      // together with the remaining phase budget as `chainBudgetMs`, which
      // overrides search_web's default 25-second chain budget (web-search.ts);
      // the per-Engine 8s budget still applies inside the chain. Engine
      // cooldown state lives in the shared in-memory module state
      // (engines/state.ts), so sub-queries through searchWeb share it.
      const searchController = new AbortController();
      const onCallerAbortSearch = () => searchController.abort();
      signal?.addEventListener("abort", onCallerAbortSearch, { once: true });
      const searchTimer = setTimeout(
        () => searchController.abort(),
        Math.max(0, searchDeadlineAt - now()),
      );
      // Read controller + 100% deadline timer are created NOW (F1), anchored at
      // call start — not after the searches with a fresh full clock.
      const readController = new AbortController();
      let deadlineHit = false;
      const onCallerAbortRead = () => readController.abort();
      signal?.addEventListener("abort", onCallerAbortRead, { once: true });
      const deadlineTimer = setTimeout(
        () => {
          deadlineHit = true;
          readController.abort();
        },
        Math.max(0, deadlineAt - now()),
      );

      const noAnswerSearch = (query: string) => ({
        payload: {
          query,
          engine: null,
          results: [],
          fallbacks: [],
          tried: [],
          filters: { domains: "none" as const, recency: "none" as const },
          provenance: "untrusted_web_data" as const,
        },
        isError: true,
      });
      let searchesDone = 0;
      emitProgress(`searching 0/${subQueries.length}`);
      const recordSearchDone = () => {
        searchesDone++;
        emitProgress(`searching ${searchesDone}/${subQueries.length}`);
      };
      const runSearches = (list: SubQueryDraft[]) =>
        mapPool(list, SEARCH_CONCURRENCY, async (sq) => {
          if (searchController.signal.aborted) {
            recordSearchDone();
            return noAnswerSearch(sq.text);
          }
          try {
            const result = await raceAbort(
              runSearch({
                query: sq.text,
                numResults: 10,
                engine: "auto",
                domains: params.domains,
                excludeDomains: params.excludeDomains,
                recency: params.recency,
                signal: searchController.signal,
                chainBudgetMs: Math.max(0, searchDeadlineAt - now()),
              }),
              searchController.signal,
            );
            recordSearchDone();
            return result;
          } catch {
            // Aborted by the phase deadline or the caller: this Sub-query got
            // no answer from any Engine. A caller abort is re-thrown below.
            recordSearchDone();
            return noAnswerSearch(sq.text);
          }
        });

      // Academic searches (#115) run the same first-round Sub-queries as web
      // (feedback round excluded, capped by depth) concurrently with the web
      // searches inside the same search phase, under the same phase deadline
      // and signal. Provider fan-out, per-Provider budgets and the arXiv
      // throttle already live inside academicSearch/the Providers.
      interface AcademicOutcome {
        payload: AcademicSearchPayload | null;
        threw: boolean;
        message?: string;
      }
      const academicProvidersAnswered = new Set<string>();
      let academicThrew = false;
      let academicThrowMessage = "";
      const runAcademicSearches = (list: SubQueryDraft[]) =>
        mapPool(list, SEARCH_CONCURRENCY, async (sq): Promise<AcademicOutcome> => {
          if (searchController.signal.aborted) return { payload: null, threw: false };
          try {
            const payload = await raceAbort(
              runAcademic(sq.text, ACADEMIC_PAPERS_PER_CALL, "auto", {
                signal: searchController.signal,
              }),
              searchController.signal,
            );
            for (const provider of payload.providers) academicProvidersAnswered.add(provider);
            return { payload, threw: false };
          } catch (error) {
            if (searchController.signal.aborted) return { payload: null, threw: false };
            academicThrew = true;
            academicThrowMessage = messageOf(error);
            return { payload: null, threw: true, message: messageOf(error) };
          }
        });

      const firstRound = [...subQueries];
      const webPromise: Promise<AnySearchResult[]> = includeWeb
        ? runSearches(firstRound)
        : Promise.resolve([]);
      const academicPromise: Promise<AcademicOutcome[]> = includeAcademic
        ? runAcademicSearches(
            firstRound.filter((sq) => sq.round !== 2).slice(0, depthCfg.academicCallCap),
          )
        : Promise.resolve([]);
      const [searches, academicOutcomes] = await Promise.all([webPromise, academicPromise]);

      // Deep feedback round (#112): after first-round results arrive, append
      // the top-scoring snippet terms to the question for up to 2 more
      // Sub-queries (5 total), through the same search machinery — and still
      // under the same search-phase deadline and timer (#113).
      if (depthName === "deep" && callerQueries.length === 0) {
        const snippets = searches.flatMap((s) => s.payload.results.map((r) => r.snippet ?? ""));
        const feedback = feedbackSubQueries(
          params.query,
          snippets,
          subQueries.map((sq) => sq.text),
          depthCfg.subQueryCap - subQueries.length,
        );
        if (feedback.length > 0) {
          subQueries.push(...feedback);
          searches.push(...(await runSearches(feedback)));
        }
      }

      clearTimeout(searchTimer);
      signal?.removeEventListener("abort", onCallerAbortSearch);
      throwIfCallerAborted();
      const anySearchFailed = searches.some((s) => s.isError);

      // Papers dedup across academic calls with the existing keys (DOI >
      // arXiv id > normalized title) via search.ts `mergePapers` — one
      // single-Paper group per returned Paper, full abstracts kept.
      const paperGroups: ProviderPapers[] = [];
      for (const outcome of academicOutcomes) {
        if (!outcome.payload) continue;
        for (const resultPaper of outcome.payload.results) {
          paperGroups.push({
            provider: resultPaper.providers?.[0] ?? outcome.payload.providers[0] ?? "arxiv",
            papers: [resultPaper],
          });
        }
      }
      const dedupedPapers: Paper[] = includeAcademic
        ? mergePapers(paperGroups, { truncateAbstract: false })
        : [];
      // Degraded academic side (#115): a call threw, or fewer than 3 Providers
      // answered AND fewer than 3 Papers came back. One Provider timing out
      // (others answered) does not degrade the side. Note (F5): Payload
      // `providers` means "answered with at least one Paper" (types.ts), so a
      // Provider answering empty is indistinguishable from one never answering
      // — acceptable under the current payload contract; do not change
      // academicSearch payload semantics to fix this.
      const academicDegraded =
        includeAcademic &&
        (academicThrew || (academicProvidersAnswered.size < 3 && dedupedPapers.length < 3));
      // Recency applies to Papers by year; year-less Papers are kept (#115).
      let papersForDigest = dedupedPapers;
      if (params.recency) {
        const cutoffYear = Number(recencyCutoff(params.recency, new Date(now())).slice(0, 4));
        papersForDigest = dedupedPapers.filter(
          (resultPaper) => resultPaper.year === undefined || resultPaper.year >= cutoffYear,
        );
      }
      const paperDoiKeys = new Set(
        papersForDigest.flatMap((resultPaper) =>
          resultPaper.doi ? [doiKey(resultPaper.doi)] : [],
        ),
      );
      const paperArxivKeys = new Set(
        papersForDigest.flatMap((resultPaper) =>
          resultPaper.arxivId ? [arxivKey(resultPaper.arxivId)] : [],
        ),
      );
      const paperCanonicalKeys = new Set(
        papersForDigest.map((resultPaper) => canonicalUrlKey(resultPaper.url)),
      );

      // Page choice: merge by canonical URL, reciprocal-rank fusion across
      // Sub-query lists, at most 2 pages per host, skip non-text extensions,
      // cap PDFs by depth, then the top N by depth.
      interface MergedResult {
        url: string;
        title: string;
        snippet: string;
        engine: string;
        date?: string;
        domain: string;
        score: number;
        bestRank: number;
        order: number;
      }
      const merged = new Map<string, MergedResult>();
      let mergeOrder = 0;
      for (const search of searches) {
        const seenInList = new Set<string>();
        for (const [idx, result] of search.payload.results.entries()) {
          const rank = idx + 1;
          const key = canonicalUrlKey(result.url);
          let entry = merged.get(key);
          if (!entry) {
            entry = {
              url: result.url,
              title: result.title || result.url,
              snippet: result.snippet,
              engine: search.payload.engine ?? result.engine,
              date: result.publishedDate,
              domain: domainOf(result.url),
              score: 0,
              bestRank: rank,
              order: mergeOrder++,
            };
            merged.set(key, entry);
          }
          if (!seenInList.has(key)) {
            seenInList.add(key);
            entry.score += 1 / (RRF_K + rank);
            entry.bestRank = Math.min(entry.bestRank, rank);
            if (!entry.snippet && result.snippet) entry.snippet = result.snippet;
          }
        }
      }
      const fused = [...merged.values()].sort(
        (a, b) => b.score - a.score || a.bestRank - b.bestRank || a.order - b.order,
      );
      const attempted: MergedResult[] = [];
      const skippedResults: { url: string; title: string; reason: string }[] = [];
      const hostCounts = new Map<string, number>();
      let pdfCount = 0;
      for (const entry of fused) {
        // A web URL identifying a returned Paper (canonical URL, arXiv id or
        // DOI in the URL) is not read: the academic source wins (#115). It is
        // merged away pre-read — not a source, counted as skipped.
        if (includeAcademic && papersForDigest.length > 0) {
          const ids = identifiersInUrl(entry.url);
          const duplicatesPaper =
            paperCanonicalKeys.has(canonicalUrlKey(entry.url)) ||
            (ids.doi !== undefined && paperDoiKeys.has(ids.doi)) ||
            (ids.arxivId !== undefined && paperArxivKeys.has(ids.arxivId));
          if (duplicatesPaper) {
            skippedResults.push({
              url: entry.url,
              title: entry.title,
              reason: "duplicate of an academic source",
            });
            continue;
          }
        }
        const ext = urlExtension(entry.url);
        const isPdf = ext === "pdf";
        let reason: string | undefined;
        if (attempted.length >= depthCfg.pageCap) reason = "over the page limit";
        else if (NON_TEXT_EXTENSIONS.has(ext)) reason = "non-text extension";
        else if (isPdf && pdfCount >= depthCfg.pdfCap) reason = "over the PDF limit";
        else if ((hostCounts.get(entry.domain) ?? 0) >= MAX_HOST_PAGES)
          reason = "over the per-host limit";
        if (reason) {
          skippedResults.push({ url: entry.url, title: entry.title, reason });
          continue;
        }
        attempted.push(entry);
        hostCounts.set(entry.domain, (hostCounts.get(entry.domain) ?? 0) + 1);
        if (isPdf) pdfCount++;
      }

      // Indexed by attempted order; reads never started (85% cutoff) leave a
      // hole and are reported as skipped instead.
      const sourcesInOrder: (CandidateSource | undefined)[] = Array.from({
        length: attempted.length,
      });
      const chunks: Chunk[] = [];
      /** Full text of successfully read (non-thin) pages by candidate index, for the page cache. */
      const readPages = new Map<number, { requestedUrl: string; page: FullTextPage }>();
      let pagesRead = 0;
      let readsStarted = 0;
      let readingStoppedForTime = false;

      // In-flight reads abort at 100% of the clock via the deadline timer
      // created at call start (F1 above); each read still has its own 10s
      // deadline inside the read.
      let readsDone = 0;
      emitProgress(`reading 0/${attempted.length}`);
      const recordReadDone = () => {
        readsDone++;
        emitProgress(`reading ${readsDone}/${attempted.length}`);
      };
      const readOutcomes = await mapPool(attempted, depthCfg.readConcurrency, async (result) => {
        const base: CandidateSource = {
          url: result.url,
          title: result.title || result.url,
          kind: "web",
          engine: result.engine,
          status: "read",
          date: result.date,
          domain: result.domain,
        };
        if (now() >= readStopAt) {
          // No new reads start after 85% of the clock.
          readingStoppedForTime = true;
          recordReadDone();
          return { base, page: undefined, notStarted: true };
        }
        readsStarted++;
        try {
          const page = await raceAbort(
            runRead(result.url, {
              isBlockedAddress: deps.isBlockedAddress,
              timeoutMs: deps.pageTimeoutMs ?? PAGE_TIMEOUT_MS,
              signal: readController.signal,
            }),
            readController.signal,
          );
          recordReadDone();
          return { base, page, notStarted: false };
        } catch (error) {
          recordReadDone();
          base.status = "failed";
          base.reason =
            deadlineHit && !signal?.aborted
              ? "aborted at the deadline"
              : error instanceof HttpStatusError
                ? `HTTP ${error.status} for ${result.url}`
                : messageOf(error);
          return { base, page: undefined, notStarted: false };
        }
      });
      clearTimeout(deadlineTimer);
      signal?.removeEventListener("abort", onCallerAbortRead);
      throwIfCallerAborted();
      for (const [pageIndex, outcome] of readOutcomes.entries()) {
        const { base, page, notStarted } = outcome;
        if (notStarted) {
          skippedResults.push({
            url: base.url,
            title: base.title,
            reason: "reading stopped for time",
          });
          continue;
        }
        sourcesInOrder[pageIndex] = base;
        if (page === undefined) continue;
        pagesRead++;
        const result = attempted[pageIndex];
        if (page.text.length < THIN_PAGE_CHARS) {
          // Thin page: the search snippet is the only candidate.
          base.status = "snippet";
          base.snippet = result.snippet;
          chunks.push(...chunkText(result.snippet, pageIndex, chunks.length, true));
        } else {
          base.title = page.title || base.title;
          readPages.set(pageIndex, { requestedUrl: result.url, page });
          chunks.push(...chunkText(page.text, pageIndex, chunks.length, false));
        }
      }

      // Academic sources (#115): each Paper is a one-page source through the
      // same chunker, ranked in the same BM25/IDF corpus as web chunks. No
      // PDF is read. A Paper with no abstract gives no Passage, is listed
      // with status "abstract" and counts as skipped ("no abstract").
      for (const resultPaper of papersForDigest) {
        const pageIndex = sourcesInOrder.length;
        sourcesInOrder.push({
          url: resultPaper.url,
          title: resultPaper.title || resultPaper.url,
          kind: "academic",
          status: "abstract",
          domain: domainOf(resultPaper.url),
          authors: resultPaper.authors?.slice(0, 3),
          ...(resultPaper.venue ? { venue: resultPaper.venue } : {}),
          ...(resultPaper.year !== undefined ? { year: resultPaper.year } : {}),
          ...(resultPaper.doi ? { doi: resultPaper.doi } : {}),
          ...(resultPaper.arxivId ? { arxivId: resultPaper.arxivId } : {}),
          providers: [...(resultPaper.providers ?? [])],
          ...(resultPaper.doi ? { paperDoi: resultPaper.doi } : {}),
          ...(resultPaper.arxivId ? { paperArxivId: resultPaper.arxivId } : {}),
        });
        const abstract = resultPaper.abstract?.trim();
        if (abstract) {
          pagesRead++;
          chunks.push(...chunkText(abstract, pageIndex, chunks.length, false));
        } else {
          skippedResults.push({
            url: resultPaper.url,
            title: resultPaper.title || resultPaper.url,
            reason: "no abstract",
          });
        }
      }

      // Rank candidate Passages with BM25 against the query only; array order is rank.
      // Ranking runs on already-read pages only: no deadline extension past 100%.
      throwIfCallerAborted();
      emitProgress("ranking");
      const scores = bm25Scores(params.query, chunks);
      const topScore = scores.length > 0 ? Math.max(...scores) : 0;
      const ranked = chunks
        .map((chunk, i) => ({ chunk, score: scores[i] }))
        .filter(({ score }) => topScore > 0 && score >= RELEVANCE_FLOOR * topScore)
        .sort((a, b) => b.score - a.score || a.chunk.order - b.chunk.order);

      // Greedy near-duplicate removal, then the per-page / per-domain / total caps.
      // Per-kind cap (#115): at most 6 of the 12 from either kind WHEN BOTH
      // kinds have candidate Passages; a single present kind may take all 12.
      // The per-domain cap applies to web only (a Paper has no domain cap;
      // the per-page cap still applies to its abstract source).
      // F6: kinds present is judged on near-dup SURVIVORS (greedy pass below,
      // caps ignored), not pre-dedup candidates — academic candidates all
      // removed as near-duplicates must not cap web at 6.
      const survivorKinds = new Set<DeepSourceKind>();
      {
        const survivorShingles: Set<string>[] = [];
        for (const item of ranked) {
          const itemShingles = shingles(item.chunk.text);
          if (survivorShingles.some((s) => jaccard(itemShingles, s) >= NEAR_DUP_JACCARD)) continue;
          survivorShingles.push(itemShingles);
          survivorKinds.add(sourcesInOrder[item.chunk.pageIndex]?.kind ?? "web");
        }
      }
      const bothKindsPresent = survivorKinds.has("web") && survivorKinds.has("academic");
      const keptShingles: Set<string>[] = [];
      const kept: typeof ranked = [];
      const perPage = new Map<number, number>();
      const perDomain = new Map<string, number>();
      const perKind = new Map<DeepSourceKind, number>();
      for (const item of ranked) {
        const itemShingles = shingles(item.chunk.text);
        if (keptShingles.some((s) => jaccard(itemShingles, s) >= NEAR_DUP_JACCARD)) continue;
        if ((perPage.get(item.chunk.pageIndex) ?? 0) >= MAX_PER_PAGE) continue;
        const candidate = sourcesInOrder[item.chunk.pageIndex];
        const kind = candidate?.kind ?? "web";
        if (bothKindsPresent && (perKind.get(kind) ?? 0) >= MAX_PER_KIND_WHEN_BOTH) continue;
        const domain = candidate?.domain ?? "";
        if (kind === "web" && (perDomain.get(domain) ?? 0) >= MAX_PER_DOMAIN) continue;
        if (kept.length >= MAX_PASSAGES) break;
        kept.push(item);
        keptShingles.push(itemShingles);
        perPage.set(item.chunk.pageIndex, (perPage.get(item.chunk.pageIndex) ?? 0) + 1);
        if (kind === "web") perDomain.set(domain, (perDomain.get(domain) ?? 0) + 1);
        perKind.set(kind, (perKind.get(kind) ?? 0) + 1);
      }

      // Deduplicated Engine errors (ADR 0004), capped at 5 listed plus a total count.
      const seenErrors = new Set<string>();
      const allErrors: DeepResearchPayloadType["errors"] = [];
      for (const fallback of searches.flatMap((s) => s.payload.fallbacks)) {
        const key = `${fallback.engine} ${fallback.kind} ${fallback.message}`;
        if (seenErrors.has(key)) continue;
        seenErrors.add(key);
        allErrors.push({
          engine: fallback.engine,
          kind: fallback.kind,
          message: fallback.message,
          hint: hintFor(fallback),
        });
      }
      if (academicDegraded) {
        allErrors.push({
          engine: "academic_search",
          kind: "network",
          message: academicThrew
            ? `academic search failed: ${academicThrowMessage}`
            : `the academic side degraded: ${academicProvidersAnswered.size} Provider(s) answered and ${dedupedPapers.length} Paper(s) returned`,
        });
      }
      if (deadlineHit) {
        allErrors.push({
          engine: "deep_research",
          kind: "network",
          message: "the deadline hit before reading finished",
        });
      }

      // `partial` (ADR 0007): set only when the deadline hit, reading stopped
      // for time, a Sub-query got no answer from any Engine, or the academic
      // side degraded (#115). A Fallback, a single slow Engine/Provider
      // timeout and individual blocked/oversize pages do NOT set it (they
      // stay in errors[]/source statuses).
      const partialReason = deadlineHit
        ? "the deadline hit"
        : readingStoppedForTime
          ? "reading stopped for time"
          : anySearchFailed
            ? "a Sub-query got no answer from any Engine"
            : academicDegraded
              ? "the academic side degraded"
              : undefined;

      const buildPayload = (passages: DeepPassage[], dropped: number): DeepResearchPayloadType => {
        // Number sources by their best Passage; failed sources follow, then
        // academic sources with no returned Passage (e.g. no abstract, #115).
        const numbering = new Map<number, number>();
        const orderedSources: DeepSource[] = [];
        let next = 1;
        const toDeepSource = (candidate: CandidateSource, number: number): DeepSource => ({
          number,
          url: candidate.url,
          title: candidate.title,
          kind: candidate.kind,
          ...(candidate.engine ? { engine: candidate.engine } : {}),
          status: candidate.status,
          ...(candidate.snippet ? { snippet: candidate.snippet } : {}),
          ...(candidate.reason ? { reason: candidate.reason } : {}),
          ...(candidate.kind === "academic"
            ? {
                ...(candidate.authors ? { authors: candidate.authors } : {}),
                ...(candidate.venue ? { venue: candidate.venue } : {}),
                ...(candidate.year !== undefined ? { year: candidate.year } : {}),
                ...(candidate.doi ? { doi: candidate.doi } : {}),
                ...(candidate.arxivId ? { arxivId: candidate.arxivId } : {}),
                ...(candidate.providers ? { providers: candidate.providers } : {}),
              }
            : {}),
        });
        for (const passage of passages) {
          if (numbering.has(passage.source)) continue;
          const candidate = sourcesInOrder[passage.source];
          if (!candidate) continue;
          numbering.set(passage.source, next);
          orderedSources.push(toDeepSource(candidate, next++));
        }
        for (const [idx, candidate] of sourcesInOrder.entries()) {
          if (!candidate || candidate.status !== "failed" || numbering.has(idx)) continue;
          numbering.set(idx, next);
          orderedSources.push(toDeepSource(candidate, next++));
        }
        for (const [idx, candidate] of sourcesInOrder.entries()) {
          if (!candidate || candidate.kind !== "academic" || numbering.has(idx)) continue;
          numbering.set(idx, next);
          orderedSources.push(toDeepSource(candidate, next++));
        }
        const renumbered = passages.map((p) => ({
          ...p,
          source: numbering.get(p.source) ?? p.source,
        }));
        return {
          query: params.query,
          subQueries: subQueries.map(({ text, origin }) => ({ text, origin })),
          depth: depthName,
          sourceKinds,
          passages: renumbered,
          sources: orderedSources,
          skipped: {
            count: skippedResults.length,
            examples: skippedResults.slice(0, MAX_SKIPPED_EXAMPLES),
          },
          partial: partialReason !== undefined,
          ...(partialReason !== undefined ? { partialReason } : {}),
          errors: allErrors.slice(0, MAX_ERRORS_LISTED),
          errorCount: allErrors.length,
          stats: {
            subQueries: subQueries.length,
            pagesAttempted: readsStarted,
            pagesRead,
            passages: renumbered.length,
            durationMs: now() - startedAt,
          },
          truncated: dropped > 0,
          droppedPassages: dropped,
          filters: searches[0]?.payload.filters ?? paramFilters,
          provenance: "untrusted_web_data",
        };
      };

      const toPassages = (items: typeof kept): DeepPassage[] =>
        items.map(({ chunk }) => {
          const source = sourcesInOrder[chunk.pageIndex];
          return {
            text: chunk.text,
            source: chunk.pageIndex,
            ...(chunk.heading ? { heading: chunk.heading } : {}),
            ...(source?.date ? { date: source.date } : {}),
          };
        });

      // F5: a degraded academic side counts as a failure for the outcome, so
      // academic-only degraded+empty is an error (partialReason still set).
      const startedSources = sourcesInOrder.filter(
        (s): s is CandidateSource => s !== undefined && s.kind === "web",
      );
      const failedSomething =
        anySearchFailed ||
        academicThrew ||
        academicDegraded ||
        deadlineHit ||
        readingStoppedForTime ||
        (readsStarted > 0 &&
          startedSources.length > 0 &&
          startedSources.every((s) => s.status === "failed"));
      const isErrorFor = (passageCount: number) => passageCount === 0 && failedSomething;

      // maxChars bounds the Rendering; the Payload is never larger. Drop
      // lowest-ranked whole. F7: stats.durationMs (and the seconds string) are
      // refreshed BEFORE the cap check on every pass, and the checked text is
      // the returned text — a refreshed duration gaining a digit (999→1000ms)
      // can therefore never push the final result over the cap unchecked.
      let current = kept;
      let payload = buildPayload(toPassages(current), 0);
      let finalText = "";
      for (;;) {
        payload = {
          ...payload,
          stats: { ...payload.stats, durationMs: now() - startedAt },
        };
        const seconds = ((now() - startedAt) / 1000).toFixed(1);
        const isError = isErrorFor(payload.passages.length);
        finalText = renderDigest(payload, seconds, isError, renderOpts);
        const over = finalText.length > maxChars || JSON.stringify(payload).length > maxChars;
        if (!over || current.length === 0) break;
        current = current.slice(0, -1);
        payload = buildPayload(toPassages(current), kept.length - current.length);
      }
      const isError = isErrorFor(payload.passages.length);

      // Page cache: only pages behind a RETURNED Passage (after the floor,
      // caps and the maxChars drop above) are stored, with their full text.
      // Snippet-status and failed pages have no full text and are never
      // cached; pages whose Passages were all dropped are not stored either.
      const pageCache = deps.pageCache ?? sharedPageCache;
      for (const pageIndex of new Set(current.map((item) => item.chunk.pageIndex))) {
        const read = readPages.get(pageIndex);
        if (read) pageCache.put(read.requestedUrl, read.page);
      }

      return {
        content: [{ type: "text" as const, text: finalText }],
        structuredContent: payload,
        isError,
        details: {},
      };
    },
  };
}

export const deepResearchTool = createDeepResearchTool();
