import type { EngineErrorKind, WebResult } from "../types.js";
import { recencyCutoff } from "./filters.js";
import { canonicalUrlKey, publishedDateFrom, truncateSnippet } from "./shared.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./types.js";

export type { EngineFilterSupport, EngineSearchRequest, WebEngine } from "./types.js";
export { EngineFailure, parseRetryAfterMs } from "./types.js";

/** Exa's kind per status (docs/research/keyed-engine-contracts.md, E2): branch on status first. */
function kindForStatus(status: number): EngineErrorKind {
  if (status === 401) return "auth";
  if (status === 402) return "quota";
  if (status === 429) return "rate_limit";
  if (status === 408 || status >= 500) return "transient";
  return "config";
}

function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.error === "string" && record.error) return record.error;
    if (typeof record.message === "string" && record.message) return record.message;
  }
  return `Exa HTTP ${status}`;
}

function snippetOf(result: Record<string, unknown>): string {
  const text =
    (typeof result.text === "string" && result.text) ||
    (Array.isArray(result.highlights)
      ? result.highlights.filter((h): h is string => typeof h === "string").join(" ")
      : "") ||
    (typeof result.summary === "string" && result.summary) ||
    "";
  return truncateSnippet(text);
}

function publishedDateOf(result: Record<string, unknown>): string | undefined {
  return publishedDateFrom(result.publishedDate);
}

async function exaSearch(request: EngineSearchRequest): Promise<WebResult[]> {
  const apiKey = process.env.EXA_API_KEY;

  let response: Response;
  try {
    response = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey ?? "" },
      body: JSON.stringify({
        query: request.query,
        numResults: request.numResults,
        ...(request.domains?.length ? { includeDomains: request.domains } : {}),
        ...(request.excludeDomains?.length ? { excludeDomains: request.excludeDomains } : {}),
        ...(request.recency
          ? { startPublishedDate: `${recencyCutoff(request.recency)}T00:00:00.000Z` }
          : {}),
      }),
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "exa",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new EngineFailure(
      "exa",
      kindForStatus(response.status),
      errorMessage(body, response.status),
      parseRetryAfterMs(response),
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new EngineFailure("exa", "transient", "Exa returned a malformed response");
  }
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) {
    throw new EngineFailure("exa", "transient", "Exa returned a malformed response");
  }

  const seen = new Set<string>();
  const mapped: WebResult[] = [];
  for (const entry of results) {
    if (!entry || typeof entry !== "object") continue;
    const result = entry as Record<string, unknown>;
    const url = typeof result.url === "string" ? result.url.trim() : "";
    if (!url || seen.has(canonicalUrlKey(url))) continue;
    seen.add(canonicalUrlKey(url));
    const publishedDate = publishedDateOf(result);
    mapped.push({
      title: typeof result.title === "string" && result.title ? result.title : url,
      url,
      snippet: snippetOf(result),
      engine: "exa",
      ...(publishedDate ? { publishedDate } : {}),
    });
  }
  return mapped.slice(0, request.numResults);
}

export const exaEngine: WebEngine = {
  name: "exa",
  envVar: "EXA_API_KEY",
  filters: { domains: "native", recency: "native" },
  search: exaSearch,
};
