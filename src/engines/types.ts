import type { EngineErrorKind, RecencyFilter, WebResult } from "../types.js";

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

/** `Retry-After` as milliseconds: seconds, or an HTTP date. Shared by Engine adapters. */
export function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}
