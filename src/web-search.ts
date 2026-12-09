import { AUTO_ENGINE_NAMES, EngineFailure, engineByName } from "./engines/registry.js";
import type { FallbackEntry, WebSearchPayload } from "./types.js";

export interface WebSearchParams {
  query: string;
  numResults?: number;
  engine?: string;
  signal?: AbortSignal;
}

const DEFAULT_NUM_RESULTS = 10;
const MAX_NUM_RESULTS = 20;

function clampNumResults(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_NUM_RESULTS;
  return Math.min(MAX_NUM_RESULTS, Math.max(1, Math.floor(value)));
}

/**
 * Ask one Engine at a time. #62 registers only Exa, so today this is a single
 * Engine; the loop, Payload, and Fallback entries are the shape the fallback
 * chain (#64) extends with more Engines and per-Engine state.
 */
export async function searchWeb(params: WebSearchParams): Promise<{
  payload: WebSearchPayload;
  isError: boolean;
}> {
  const numResults = clampNumResults(params.numResults);
  const named = params.engine && params.engine !== "auto" ? params.engine : undefined;
  const candidates = named ? [named] : [...AUTO_ENGINE_NAMES];

  const payload: WebSearchPayload = {
    query: params.query,
    engine: null,
    results: [],
    fallbacks: [],
    tried: [],
    filters: { domains: "none", recency: "none" },
    provenance: "untrusted_web_data",
  };

  for (const name of candidates) {
    const engine = engineByName(name);
    if (!engine) {
      payload.fallbacks.push({
        engine: name,
        kind: "config",
        message: `Unknown web search engine: ${name}`,
      } satisfies FallbackEntry);
      continue;
    }
    payload.tried.push(name);

    const key = engine.envVar ? process.env[engine.envVar]?.trim() : undefined;
    if (engine.envVar && !key) {
      payload.fallbacks.push({
        engine: name,
        kind: "auth",
        message: `${engine.envVar} is not set; set ${engine.envVar} to use the ${name} engine`,
      });
      continue;
    }

    try {
      const results = await engine.search({
        query: params.query,
        numResults,
        signal: params.signal,
      });
      payload.engine = name;
      payload.results = results;
      return { payload, isError: false };
    } catch (error) {
      if (error instanceof EngineFailure) {
        payload.fallbacks.push({ engine: name, kind: error.kind, message: error.message });
      } else {
        payload.fallbacks.push({
          engine: name,
          kind: "network",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return { payload, isError: true };
}
