import { clean } from "../text.js";
import type { EngineErrorKind, RecencyFilter, WebResult } from "../types.js";
import { recencyCutoff } from "./filters.js";

/** A web search Engine failure, already classified by the Engine's adapter (#60, ADR 0004). */
export class EngineFailure extends Error {
  readonly engine: string;
  readonly kind: EngineErrorKind;
  readonly retryAfterMs?: number;

  constructor(engine: string, kind: EngineErrorKind, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "EngineFailure";
    this.engine = engine;
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface EngineSearchRequest {
  query: string;
  numResults: number;
  /** Normalized include domains (see engines/filters.ts); empty/absent = no filter. */
  domains?: string[];
  /** Normalized exclude domains; empty/absent = no filter. */
  excludeDomains?: string[];
  recency?: RecencyFilter;
  signal?: AbortSignal;
}

/**
 * Native filter support an Engine adapter declares (#67 seam for #70-#74):
 * "native" = send the filter to the Engine; "none" = rely on the client-side
 * re-application in web-search.ts (domains are then recorded as `client`,
 * recency as `partial`, since undated results are kept).
 */
export interface EngineFilterSupport {
  domains: "native" | "none";
  recency: "native" | "none";
}

/** One web search Engine. Adding an Engine is one adapter plus one registry entry. */
export interface WebEngine {
  name: string;
  /** Env var holding the key, read on every call; absent for keyless Engines. */
  envVar?: string;
  filters: EngineFilterSupport;
  /**
   * Per-recency override (#72): an Engine may support some recency windows
   * natively but not others (SearXNG has no `week`). Returning "none" for a
   * window records it as `partial` in the Payload.
   */
  recencySupport?: (recency: RecencyFilter) => "native" | "none";
  search: (request: EngineSearchRequest) => Promise<WebResult[]>;
}

const SNIPPET_MAX_CHARS = 600;

/** `Retry-After` as milliseconds: seconds, or an HTTP date. Shared by Engine adapters. */
export function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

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
  return clean(text).slice(0, SNIPPET_MAX_CHARS);
}

function publishedDateOf(result: Record<string, unknown>): string | undefined {
  const raw = result.publishedDate;
  if (typeof raw !== "string") return undefined;
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : undefined;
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
    if (!url || seen.has(url)) continue;
    seen.add(url);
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
