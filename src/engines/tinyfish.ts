import type { EngineErrorKind, WebResult } from "../types.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./types.js";
import { canonicalUrlKey, publishedDateFrom, truncateSnippet } from "./shared.js";
import { recencyCutoff } from "./filters.js";

const ENDPOINT = "https://api.search.tinyfish.ai";

/**
 * TinyFish's kind per status (docs/research/keyed-engine-contracts.md, F3):
 * branch on status first, except 429, which TinyFish reuses for both the
 * per-minute rate limit and the daily free allowance. F3 documents the daily
 * 429 as `details.reason: "free_allowance_exhausted"` with
 * `window_seconds: 86400` and NO `Retry-After` (S5): quota only on that
 * exhausted signal without `Retry-After`; a 429 carrying `Retry-After` is
 * rate_limit, as is a bare 429 with no details.
 */
function kindFor(response: Response, body: unknown): EngineErrorKind {
  const { status } = response;
  if (status === 401) return "auth";
  if (status === 402) return "quota";
  if (status === 429) {
    const details = errorDetails(body);
    const exhausted =
      details?.reason === "free_allowance_exhausted" || details?.window_seconds === 86400;
    if (exhausted && !response.headers.get("retry-after")) {
      return "quota";
    }
    return "rate_limit";
  }
  if (status === 408 || status >= 500) return "transient";
  return "config";
}

function errorDetails(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object") return undefined;
  const error = (body as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return undefined;
  const details = (error as Record<string, unknown>).details;
  return details && typeof details === "object" ? (details as Record<string, unknown>) : undefined;
}

function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    const error = record.error;
    if (error && typeof error === "object") {
      const message = (error as Record<string, unknown>).message;
      if (typeof message === "string" && message) return message;
    }
    if (typeof error === "string" && error) return error;
    if (typeof record.message === "string" && record.message) return record.message;
  }
  return `TinyFish HTTP ${status}`;
}

function snippetOf(result: Record<string, unknown>): string {
  const text = typeof result.snippet === "string" ? result.snippet : "";
  return truncateSnippet(text);
}

function publishedDateOf(result: Record<string, unknown>): string | undefined {
  return publishedDateFrom(result.date);
}

async function tinyfishSearch(request: EngineSearchRequest): Promise<WebResult[]> {
  const apiKey = process.env.TINYFISH_API_KEY;

  // Documented GET (F1/F2): all parameters in the query string, domain lists
  // comma-separated; recency is the `after_date` bound, never combined with
  // `recency_minutes` (the two are mutually exclusive, F1).
  const url = new URL(ENDPOINT);
  url.searchParams.set("query", request.query);
  if (request.domains?.length) url.searchParams.set("include_domains", request.domains.join(","));
  if (request.excludeDomains?.length)
    url.searchParams.set("exclude_domains", request.excludeDomains.join(","));
  if (request.recency) url.searchParams.set("after_date", recencyCutoff(request.recency));

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { "X-API-Key": apiKey ?? "" },
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "tinyfish",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new EngineFailure(
      "tinyfish",
      kindFor(response, body),
      errorMessage(body, response.status),
      parseRetryAfterMs(response),
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new EngineFailure("tinyfish", "transient", "TinyFish returned a malformed response");
  }
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) {
    throw new EngineFailure("tinyfish", "transient", "TinyFish returned a malformed response");
  }

  const seen = new Set<string>();
  const mapped: WebResult[] = [];
  for (const entry of results) {
    if (!entry || typeof entry !== "object") continue;
    const result = entry as Record<string, unknown>;
    const urlValue = typeof result.url === "string" ? result.url.trim() : "";
    if (!urlValue || seen.has(canonicalUrlKey(urlValue))) continue;
    seen.add(canonicalUrlKey(urlValue));
    const publishedDate = publishedDateOf(result);
    mapped.push({
      title: typeof result.title === "string" && result.title ? result.title : urlValue,
      url: urlValue,
      snippet: snippetOf(result),
      engine: "tinyfish",
      ...(publishedDate ? { publishedDate } : {}),
    });
  }
  return mapped.slice(0, request.numResults);
}

export const tinyfishEngine: WebEngine = {
  name: "tinyfish",
  envVar: "TINYFISH_API_KEY",
  filters: { domains: "native", recency: "native" },
  search: tinyfishSearch,
};
