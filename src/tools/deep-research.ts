import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import type { BlockedAddressCheck } from "../fetch/http-client.js";
import { HttpStatusError } from "../fetch/http-client.js";
import { readFullTextPage, type FullTextPage } from "../fetch/page-read.js";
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
import { messageOf } from "../errors.js";

export type { DeepResearchPayloadType as DeepResearchPayload };

export const DEEP_DEFAULT_MAX_CHARS = 8_000;
export const DEEP_MAX_MAX_CHARS = 30_000;
/** Thin-page threshold mirrors fetch_page's definition (under 200 extracted chars). */
const THIN_PAGE_CHARS = 200;
const MAX_PAGES = 6;
const PAGE_TIMEOUT_MS = 10_000;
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
  /** Per-page read deadline in ms; defaults to 10s. */
  pageTimeoutMs?: number;
  /**
   * Shared page cache: pages that contributed a returned Passage are stored
   * here (full extracted text + title) so a follow-up `fetch_page` costs no
   * download. Defaults to the shared singleton.
   */
  pageCache?: PageCache;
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
  engine: string;
  status: DeepSource["status"];
  snippet?: string;
  reason?: string;
  date?: string;
  domain: string;
}

const FETCH_PAGE_HINT =
  "To read a source in full, call fetch_page({ url }) with the source URL above.";

function renderDigest(payload: DeepResearchPayloadType, seconds: string, isError: boolean): string {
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
    lines.push(`### ${source.number}. ${source.title}`);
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
  return {
    name: "deep_research",
    label: "Deep Research",
    description:
      "Research a question through web search and page reading, returning a Digest of ranked " +
      "Passages grouped under numbered sources (tracer: one Sub-query, up to 6 pages read). " +
      "The Digest is bounded by maxChars and marked as untrusted web data.",
    promptSnippet: "Deep research a question into a bounded Digest of cited Passages",
    parameters: Type.Object({
      query: Type.String({ description: "The question; Passages are scored against it" }),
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
        maxChars?: number;
        domains?: string[];
        excludeDomains?: string[];
        recency?: RecencyFilter;
      },
      signal?: AbortSignal,
    ) {
      const startedAt = Date.now();
      const maxChars = effectiveMaxChars(params.maxChars);
      // Tracer: exactly one Sub-query, the caller's query verbatim.
      const subQueries = [{ text: params.query, origin: "caller" as const }];

      const search = await runSearch({
        query: params.query,
        numResults: 10,
        engine: "auto",
        domains: params.domains,
        excludeDomains: params.excludeDomains,
        recency: params.recency,
        signal,
      });

      const attempted = search.payload.results.slice(0, MAX_PAGES);
      const skippedResults = search.payload.results.slice(MAX_PAGES);
      const sourcesInOrder: CandidateSource[] = [];
      const chunks: Chunk[] = [];
      /** Full text of successfully read (non-thin) pages by candidate index, for the page cache. */
      const readPages = new Map<number, { requestedUrl: string; page: FullTextPage }>();
      let pagesRead = 0;

      for (const [pageIndex, result] of attempted.entries()) {
        const base: CandidateSource = {
          url: result.url,
          title: result.title || result.url,
          engine: search.payload.engine ?? result.engine,
          status: "read",
          date: result.publishedDate,
          domain: domainOf(result.url),
        };
        try {
          const page = await readFullTextPage(result.url, {
            isBlockedAddress: deps.isBlockedAddress,
            timeoutMs: deps.pageTimeoutMs ?? PAGE_TIMEOUT_MS,
            signal,
          });
          pagesRead++;
          if (page.text.length < THIN_PAGE_CHARS) {
            // Thin page: the search snippet is the only candidate.
            base.status = "snippet";
            base.snippet = result.snippet;
            sourcesInOrder.push(base);
            chunks.push(...chunkText(result.snippet, pageIndex, chunks.length, true));
          } else {
            base.title = page.title || base.title;
            sourcesInOrder.push(base);
            readPages.set(pageIndex, { requestedUrl: result.url, page });
            chunks.push(...chunkText(page.text, pageIndex, chunks.length, false));
          }
        } catch (error) {
          base.status = "failed";
          base.reason =
            error instanceof HttpStatusError
              ? `HTTP ${error.status} for ${result.url}`
              : messageOf(error);
          sourcesInOrder.push(base);
        }
      }

      // Rank candidate Passages with BM25 against the query only; array order is rank.
      const scores = bm25Scores(params.query, chunks);
      const topScore = scores.length > 0 ? Math.max(...scores) : 0;
      const ranked = chunks
        .map((chunk, i) => ({ chunk, score: scores[i] }))
        .filter(({ score }) => topScore > 0 && score >= RELEVANCE_FLOOR * topScore)
        .sort((a, b) => b.score - a.score || a.chunk.order - b.chunk.order);

      // Greedy near-duplicate removal, then the per-page / per-domain / total caps.
      const keptShingles: Set<string>[] = [];
      const kept: typeof ranked = [];
      const perPage = new Map<number, number>();
      const perDomain = new Map<string, number>();
      for (const item of ranked) {
        const itemShingles = shingles(item.chunk.text);
        if (keptShingles.some((s) => jaccard(itemShingles, s) >= NEAR_DUP_JACCARD)) continue;
        if ((perPage.get(item.chunk.pageIndex) ?? 0) >= MAX_PER_PAGE) continue;
        const domain = sourcesInOrder[item.chunk.pageIndex]?.domain ?? "";
        if ((perDomain.get(domain) ?? 0) >= MAX_PER_DOMAIN) continue;
        if (kept.length >= MAX_PASSAGES) break;
        kept.push(item);
        keptShingles.push(itemShingles);
        perPage.set(item.chunk.pageIndex, (perPage.get(item.chunk.pageIndex) ?? 0) + 1);
        perDomain.set(domain, (perDomain.get(domain) ?? 0) + 1);
      }

      // Deduplicated Engine errors (ADR 0004), capped at 5 listed plus a total count.
      const seenErrors = new Set<string>();
      const allErrors: DeepResearchPayloadType["errors"] = [];
      for (const fallback of search.payload.fallbacks) {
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

      const buildPayload = (passages: DeepPassage[], dropped: number): DeepResearchPayloadType => {
        // Number sources by their best Passage; failed sources follow.
        const numbering = new Map<number, number>();
        const orderedSources: DeepSource[] = [];
        let next = 1;
        for (const passage of passages) {
          if (numbering.has(passage.source)) continue;
          const candidate = sourcesInOrder[passage.source];
          if (!candidate) continue;
          numbering.set(passage.source, next);
          orderedSources.push({
            number: next++,
            url: candidate.url,
            title: candidate.title,
            kind: "web",
            engine: candidate.engine,
            status: candidate.status,
            ...(candidate.snippet ? { snippet: candidate.snippet } : {}),
            ...(candidate.reason ? { reason: candidate.reason } : {}),
          });
        }
        for (const [idx, candidate] of sourcesInOrder.entries()) {
          if (candidate.status !== "failed" || numbering.has(idx)) continue;
          numbering.set(idx, next);
          orderedSources.push({
            number: next++,
            url: candidate.url,
            title: candidate.title,
            kind: "web",
            engine: candidate.engine,
            status: candidate.status,
            ...(candidate.reason ? { reason: candidate.reason } : {}),
          });
        }
        const renumbered = passages.map((p) => ({
          ...p,
          source: numbering.get(p.source) ?? p.source,
        }));
        return {
          query: params.query,
          subQueries,
          depth: "standard",
          sourceKinds: ["web"],
          passages: renumbered,
          sources: orderedSources,
          skipped: {
            count: skippedResults.length,
            examples: skippedResults.slice(0, MAX_SKIPPED_EXAMPLES).map((r) => ({
              url: r.url,
              title: r.title,
              reason: "over the page limit",
            })),
          },
          partial: search.isError,
          ...(search.isError
            ? { partialReason: "the Sub-query got no answer from any Engine" }
            : {}),
          errors: allErrors.slice(0, MAX_ERRORS_LISTED),
          errorCount: allErrors.length,
          stats: {
            subQueries: subQueries.length,
            pagesAttempted: attempted.length,
            pagesRead,
            passages: renumbered.length,
            durationMs: Date.now() - startedAt,
          },
          truncated: dropped > 0,
          droppedPassages: dropped,
          filters: search.payload.filters,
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

      // maxChars bounds the Rendering; the Payload is never larger. Drop lowest-ranked whole.
      let current = kept;
      let payload = buildPayload(toPassages(current), 0);
      const secondsNow = () => ((Date.now() - startedAt) / 1000).toFixed(1);
      while (
        current.length > 0 &&
        (renderDigest(payload, secondsNow(), false).length > maxChars ||
          JSON.stringify(payload).length > maxChars)
      ) {
        current = current.slice(0, -1);
        payload = buildPayload(toPassages(current), kept.length - current.length);
      }
      if (current.length < kept.length) {
        payload = buildPayload(toPassages(current), kept.length - current.length);
      }

      // Page cache: only pages behind a RETURNED Passage (after the floor,
      // caps and the maxChars drop above) are stored, with their full text.
      // Snippet-status and failed pages have no full text and are never
      // cached; pages whose Passages were all dropped are not stored either.
      const pageCache = deps.pageCache ?? sharedPageCache;
      for (const pageIndex of new Set(current.map((item) => item.chunk.pageIndex))) {
        const read = readPages.get(pageIndex);
        if (read) pageCache.put(read.requestedUrl, read.page);
      }

      const gathered = payload.passages.length > 0;
      const failedSomething =
        search.isError ||
        (attempted.length > 0 && sourcesInOrder.every((s) => s.status === "failed"));
      const isError = !gathered && failedSomething;

      // Refresh stats seconds-sensitive fields after any dropping.
      payload = {
        ...payload,
        stats: { ...payload.stats, durationMs: Date.now() - startedAt },
      };

      return {
        content: [{ type: "text" as const, text: renderDigest(payload, secondsNow(), isError) }],
        structuredContent: payload,
        isError,
        details: {},
      };
    },
  };
}

export const deepResearchTool = createDeepResearchTool();
