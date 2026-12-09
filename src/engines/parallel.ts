import { clean } from "../text.js";
import type { EngineErrorKind, WebResult } from "../types.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./exa.js";
import { recencyCutoff } from "./filters.js";

const SNIPPET_MAX_CHARS = 600;

/**
 * Parallel's kind per status (docs/research/keyed-engine-contracts.md, P3):
 * branch on status first. A bare 429 is `rate_limit` (Parallel documents no
 * tag/`Retry-After` to tell quota apart; 402 is the quota signal).
 */
function kindForStatus(status: number): EngineErrorKind {
  if (status === 401) return "auth";
  if (status === 402) return "quota";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 500 || status === 502 || status === 503) return "transient";
  if (status >= 500) return "transient";
  return "config";
}

/**
 * Tolerate all three documented Parallel error shapes (P1/P3):
 * `{"error":{"message":"…","detail":{…}}}`, `{"code":16,"message":"…"}`,
 * and `{"type":"error","error":{"ref_id":"…","message":"…"}}`.
 */
function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (record.error && typeof record.error === "object") {
      const message = (record.error as Record<string, unknown>).message;
      if (typeof message === "string" && message) return message;
    }
    if (typeof record.error === "string" && record.error) return record.error;
    if (typeof record.message === "string" && record.message) return record.message;
  }
  return `Parallel HTTP ${status}`;
}

function snippetOf(result: Record<string, unknown>): string {
  const text = Array.isArray(result.excerpts)
    ? result.excerpts.filter((e): e is string => typeof e === "string").join(" ")
    : typeof result.excerpts === "string"
      ? result.excerpts
      : "";
  return clean(text).slice(0, SNIPPET_MAX_CHARS);
}

function publishedDateOf(result: Record<string, unknown>): string | undefined {
  const raw = result.publish_date;
  if (typeof raw !== "string") return undefined;
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : undefined;
}

async function parallelSearch(request: EngineSearchRequest): Promise<WebResult[]> {
  const apiKey = process.env.PARALLEL_API_KEY;

  const sourcePolicy: Record<string, unknown> = {};
  if (request.domains?.length) sourcePolicy.include_domains = request.domains;
  if (request.excludeDomains?.length) sourcePolicy.exclude_domains = request.excludeDomains;
  if (request.recency) sourcePolicy.after_date = recencyCutoff(request.recency);

  let response: Response;
  try {
    response = await fetch("https://api.parallel.ai/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey ?? "" },
      body: JSON.stringify({
        search_queries: [request.query],
        advanced_settings: {
          max_results: request.numResults,
          ...(Object.keys(sourcePolicy).length ? { source_policy: sourcePolicy } : {}),
        },
      }),
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "parallel",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new EngineFailure(
      "parallel",
      kindForStatus(response.status),
      errorMessage(body, response.status),
      parseRetryAfterMs(response),
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new EngineFailure("parallel", "transient", "Parallel returned a malformed response");
  }
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) {
    throw new EngineFailure("parallel", "transient", "Parallel returned a malformed response");
  }

  const seen = new Set<string>();
  const mapped: WebResult[] = [];
  for (const entry of results) {
    if (!entry || typeof entry !== "object") continue;
    const result = entry as Record<string, unknown>;
    const url = typeof result.url === "string" ? result.url.trim() : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const publishedDate = publishedDateOf(result);
    mapped.push({
      title: typeof result.title === "string" && result.title ? result.title : url,
      url,
      snippet: snippetOf(result),
      engine: "parallel",
      ...(publishedDate ? { publishedDate } : {}),
    });
  }
  return mapped.slice(0, request.numResults);
}

export const parallelEngine: WebEngine = {
  name: "parallel",
  envVar: "PARALLEL_API_KEY",
  filters: { domains: "native", recency: "native" },
  search: parallelSearch,
};
