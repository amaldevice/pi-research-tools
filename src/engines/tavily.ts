import { clean } from "../text.js";
import type { EngineErrorKind, WebResult } from "../types.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./exa.js";

const SNIPPET_MAX_CHARS = 600;

/** Tavily's kind per status (docs/research/keyed-engine-contracts.md, T1/T3): branch on status first. */
function kindForStatus(status: number): EngineErrorKind {
  if (status === 401) return "auth";
  if (status === 432 || status === 433) return "quota";
  if (status === 429) return "rate_limit";
  if (status === 408 || status >= 500) return "transient";
  return "config";
}

function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const detail = (body as Record<string, unknown>).detail;
    if (detail && typeof detail === "object") {
      const message = (detail as Record<string, unknown>).error;
      if (typeof message === "string" && message) return message;
    }
    if (typeof detail === "string" && detail) return detail;
    const record = body as Record<string, unknown>;
    if (typeof record.error === "string" && record.error) return record.error;
    if (typeof record.message === "string" && record.message) return record.message;
  }
  return `Tavily HTTP ${status}`;
}

function snippetOf(result: Record<string, unknown>): string {
  const text = typeof result.content === "string" ? result.content : "";
  return clean(text).slice(0, SNIPPET_MAX_CHARS);
}

function publishedDateOf(result: Record<string, unknown>): string | undefined {
  const raw = result.published_date;
  if (typeof raw !== "string") return undefined;
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : undefined;
}

async function tavilySearch(request: EngineSearchRequest): Promise<WebResult[]> {
  const apiKey = process.env.TAVILY_API_KEY;

  let response: Response;
  try {
    response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${apiKey ?? ""}`,
      },
      body: JSON.stringify({
        query: request.query,
        max_results: request.numResults,
        include_published_date: true,
        ...(request.domains?.length ? { include_domains: request.domains } : {}),
        ...(request.excludeDomains?.length ? { exclude_domains: request.excludeDomains } : {}),
        ...(request.recency ? { time_range: request.recency } : {}),
      }),
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "tavily",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new EngineFailure(
      "tavily",
      kindForStatus(response.status),
      errorMessage(body, response.status),
      parseRetryAfterMs(response),
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new EngineFailure("tavily", "transient", "Tavily returned a malformed response");
  }
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) {
    throw new EngineFailure("tavily", "transient", "Tavily returned a malformed response");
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
      engine: "tavily",
      ...(publishedDate ? { publishedDate } : {}),
    });
  }
  return mapped.slice(0, request.numResults);
}

export const tavilyEngine: WebEngine = {
  name: "tavily",
  envVar: "TAVILY_API_KEY",
  filters: { domains: "native", recency: "native" },
  search: tavilySearch,
};
