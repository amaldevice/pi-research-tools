import { clean } from "../text.js";
import type { EngineErrorKind, RecencyFilter, WebResult } from "../types.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./exa.js";

const SNIPPET_MAX_CHARS = 600;

/** SearXNG's widened native window (#72): it has day/month/year but no week. */
export function searxngTimeRange(recency: RecencyFilter): string {
  return recency === "week" ? "month" : recency;
}

/**
 * Accepted `SEARXNG_URL` values (#72 implementer decision, tested in
 * search-web-searxng.test.ts): an http(s) instance base URL. A trailing
 * slash is stripped, a trailing `/search` (with optional slash) is stripped
 * so the endpoint is appended exactly once, and a path prefix is preserved
 * (an instance may live under e.g. `/searxng`). Embedded credentials,
 * a query string, and a fragment are rejected: they cannot be part of a
 * base URL we append `/search?...` to. Whitespace around the value is trimmed.
 */
export function searxngSearchUrl(raw: string): string {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EngineFailure(
      "searxng",
      "config",
      `SEARXNG_URL is not a valid URL (${value}); set SEARXNG_URL to an http(s) SearXNG instance base URL`,
    );
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new EngineFailure(
      "searxng",
      "config",
      `SEARXNG_URL must be an http(s) base URL without credentials, query, or fragment (${value}); set SEARXNG_URL to an http(s) SearXNG instance base URL`,
    );
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/search$/, "");
  return `${url.origin}${path}/search`;
}

/**
 * SearXNG's kind per status (docs/research/keyless-engine-contracts.md §2.4,
 * spec #60): 403 is `config` (the `json` format is not enabled on the
 * instance) — never `auth`, since keyless SearXNG has no key to be wrong.
 * 429 is `rate_limit`; 408/5xx are `transient`; anything else is `config`.
 */
function kindForStatus(status: number): EngineErrorKind {
  if (status === 403) return "config";
  if (status === 429) return "rate_limit";
  if (status === 408 || status >= 500) return "transient";
  return "config";
}

function snippetOf(result: Record<string, unknown>): string {
  const text =
    (typeof result.content === "string" && result.content) ||
    (typeof result.snippet === "string" && result.snippet) ||
    "";
  return clean(text).slice(0, SNIPPET_MAX_CHARS);
}

function publishedDateOf(result: Record<string, unknown>): string | undefined {
  for (const field of ["publishedDate", "published_date", "published"]) {
    const raw = result[field];
    if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  }
  return undefined;
}

async function searxngSearch(request: EngineSearchRequest): Promise<WebResult[]> {
  const base = searxngSearchUrl(process.env.SEARXNG_URL ?? "");
  const url = new URL(base);
  url.searchParams.set("q", request.query);
  url.searchParams.set("format", "json");
  if (request.recency) url.searchParams.set("time_range", searxngTimeRange(request.recency));

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "searxng",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const detail = body.trim() ? `: ${body.trim().slice(0, 200)}` : "";
    const message =
      response.status === 403
        ? `SearXNG HTTP 403: the instance at SEARXNG_URL has not enabled the json format; enable json in search.formats on the instance${detail}`
        : `SearXNG HTTP ${response.status}${detail}`;
    throw new EngineFailure(
      "searxng",
      kindForStatus(response.status),
      message,
      parseRetryAfterMs(response),
    );
  }

  // A 200 where JSON was requested can still be an HTML gate page in front
  // of the instance (research §2.4): never trust the status alone.
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  const text = await response.text().catch(() => "");
  if (contentType.includes("text/html")) {
    throw new EngineFailure(
      "searxng",
      "blocked",
      "SearXNG returned an HTML page where JSON was requested (possible browser-verification gate)",
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new EngineFailure(
      "searxng",
      "blocked",
      "SearXNG returned a non-JSON response where JSON was requested (possible browser-verification gate)",
    );
  }
  const record = body as { results?: unknown; unresponsive_engines?: unknown } | null;
  if (!record || !Array.isArray(record.results)) {
    throw new EngineFailure("searxng", "transient", "SearXNG returned a malformed response");
  }
  if (record.results.length === 0) {
    const unresponsive = Array.isArray(record.unresponsive_engines)
      ? record.unresponsive_engines
      : [];
    if (unresponsive.length > 0) {
      const names = unresponsive
        .map((entry) =>
          Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : String(entry),
        )
        .join(", ");
      throw new EngineFailure(
        "searxng",
        "transient",
        `SearXNG returned no results with unresponsive engines: ${names}`,
      );
    }
    return [];
  }

  const seen = new Set<string>();
  const mapped: WebResult[] = [];
  for (const entry of record.results) {
    if (!entry || typeof entry !== "object") continue;
    const result = entry as Record<string, unknown>;
    const urlValue = typeof result.url === "string" ? result.url.trim() : "";
    if (!urlValue || seen.has(urlValue)) continue;
    seen.add(urlValue);
    const publishedDate = publishedDateOf(result);
    mapped.push({
      title: typeof result.title === "string" && result.title ? result.title : urlValue,
      url: urlValue,
      snippet: snippetOf(result),
      engine: "searxng",
      ...(publishedDate ? { publishedDate } : {}),
    });
  }
  return mapped.slice(0, request.numResults);
}

export const searxngEngine: WebEngine = {
  name: "searxng",
  envVar: "SEARXNG_URL",
  // No native domain filter: domains are enforced client-side (#67), recorded
  // as `client`. Recency is native for day/month/year; week has no SearXNG
  // window, so it widens to month and is recorded `partial` (the client-side
  // re-application still drops known-dated results outside the true week).
  filters: { domains: "none", recency: "native" },
  recencySupport: (recency) => (recency === "week" ? "none" : "native"),
  search: searxngSearch,
};
