import { applyClientFilters, normalizeDomains, type NormalizedFilters } from "./engines/filters.js";
import {
  EngineFailure,
  engineByName,
  resolveAutoCandidates,
  webSearchEnvVarsToSet,
  type WebEngine,
} from "./engines/registry.js";
import { applyEngineFailure, engineState } from "./engines/state.js";
import type { FallbackEntry, RecencyFilter, WebSearchFilters, WebSearchPayload } from "./types.js";

export { resetEngineState, transitionForKind } from "./engines/state.js";

export interface WebSearchParams {
  query: string;
  numResults?: number;
  engine?: string;
  domains?: string[];
  excludeDomains?: string[];
  recency?: RecencyFilter;
  signal?: AbortSignal;
  /**
   * Overall chain budget in ms, overriding the default 25s (#113: deep_research
   * passes its search-phase budget so the phase deadline, not the chain cap,
   * bounds the search). The per-Engine 8s budget still applies, bounded by
   * the remaining chain budget.
   */
  chainBudgetMs?: number;
}

/**
 * How the requested filters were enforced for one Engine (#67): native when
 * the Engine received them, otherwise `client` for domains (exactly
 * enforceable) and `partial` for recency (known dates dropped, undated kept).
 * No filter requested records `none`.
 */
function filtersFor(engine: WebEngine, filters: NormalizedFilters): WebSearchFilters {
  const domainRequested = filters.domains.length > 0 || filters.excludeDomains.length > 0;
  return {
    domains: !domainRequested ? "none" : engine.filters.domains === "native" ? "native" : "client",
    recency: !filters.recency
      ? "none"
      : (engine.recencySupport?.(filters.recency) ?? engine.filters.recency) === "native"
        ? "native"
        : "partial",
  };
}

const DEFAULT_NUM_RESULTS = 10;
const MAX_NUM_RESULTS = 20;
const ENGINE_BUDGET_MS = 8_000;
const CHAIN_BUDGET_MS = 25_000;

function clampNumResults(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_NUM_RESULTS;
  return Math.min(MAX_NUM_RESULTS, Math.max(1, Math.floor(value)));
}

/**
 * Ask one Engine at a time in registry order (ADR 0004): skip `no_key`,
 * `cooling_down`, and `disabled_for_session` Engines in `auto`; a named
 * Engine gets no Fallback, ignores `cooling_down`, and is refused only for
 * `no_key`/`disabled_for_session`. Each Engine gets 8s and the chain 25s,
 * covering the body read; a user cancel stops the whole chain, an Engine
 * timeout moves on. State is in memory; env vars are read on every call.
 */
export async function searchWeb(params: WebSearchParams): Promise<{
  payload: WebSearchPayload;
  isError: boolean;
}> {
  const numResults = clampNumResults(params.numResults);
  const filters: NormalizedFilters = {
    domains: normalizeDomains(params.domains),
    excludeDomains: normalizeDomains(params.excludeDomains),
    recency: params.recency,
  };
  const chainBudgetMs =
    params.chainBudgetMs !== undefined &&
    Number.isFinite(params.chainBudgetMs) &&
    params.chainBudgetMs > 0
      ? params.chainBudgetMs
      : CHAIN_BUDGET_MS;
  const named = params.engine && params.engine !== "auto" ? params.engine : undefined;
  // WEB_SEARCH_ENGINES / default order, resolved from the env on every call (#68).
  const candidates = named ? [named] : resolveAutoCandidates();
  const startedAt = Date.now();

  const payload: WebSearchPayload = {
    query: params.query,
    engine: null,
    results: [],
    fallbacks: [],
    tried: [],
    filters: { domains: "none", recency: "none" },
    provenance: "untrusted_web_data",
  };

  if (params.signal?.aborted) return { payload, isError: true };

  let emptyAnswerer: string | undefined;

  for (const name of candidates) {
    if (params.signal?.aborted) return { payload, isError: true };
    if (Date.now() - startedAt >= chainBudgetMs) break;

    const engine = engineByName(name);
    if (!engine) {
      // Unknown name (e.g. a typo in WEB_SEARCH_ENGINES): reported as a
      // config Fallback and skipped — never crashes the call (#68).
      payload.fallbacks.push({
        engine: name,
        kind: "config",
        message: named
          ? `Unknown web search engine: ${name}`
          : `Unknown web search engine in WEB_SEARCH_ENGINES: ${name}`,
      } satisfies FallbackEntry);
      continue;
    }

    const key = engine.envVar ? process.env[engine.envVar]?.trim() : undefined;
    if (engine.envVar && !key) {
      // S4 (#60 Payload: fallbacks are "one per Engine that failed before the
      // answer"): an Engine skipped for no_key was never attempted, so in
      // `auto` it gets no Fallback entry. A NAMED Engine's refusal is the
      // call's error itself and is preserved.
      if (named) {
        payload.fallbacks.push({
          engine: name,
          kind: "auth",
          message: `${engine.envVar} is not set; set ${engine.envVar} to use the ${name} engine`,
        });
      }
      continue;
    }

    const state = engineState(name);
    if (state?.state === "disabled_for_session") {
      if (named) {
        payload.fallbacks.push({
          engine: name,
          kind: state.kind,
          message: `${name} is disabled_for_session (${state.kind}): ${state.message}`,
        });
      }
      continue;
    }
    if (state?.state === "cooling_down" && !named) {
      // S4: skipped while cooling_down — never attempted, no Fallback entry.
      continue;
    }

    payload.tried.push(name);

    const budgetMs = Math.min(
      ENGINE_BUDGET_MS,
      Math.max(0, chainBudgetMs - (Date.now() - startedAt)),
    );
    const controller = new AbortController();
    let timedOut = false;
    let cancelled = false;
    const onUserAbort = () => {
      cancelled = true;
      controller.abort();
    };
    if (params.signal?.aborted) return { payload, isError: true };
    params.signal?.addEventListener("abort", onUserAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, budgetMs);
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      });
    });

    try {
      const searchPromise = engine.search({
        query: params.query,
        numResults,
        domains: filters.domains,
        excludeDomains: filters.excludeDomains,
        recency: filters.recency,
        signal: controller.signal,
      });
      // An attempt that lost the race may settle later; that is never unhandled.
      searchPromise.catch(() => {});
      const rawResults = await Promise.race([searchPromise, aborted]);
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onUserAbort);
      // Domain/recency filters are always re-applied client-side (#67), so an
      // Engine that mis-filters cannot leak off-domain or stale results.
      const results = applyClientFilters(rawResults, filters);
      payload.filters = filtersFor(engine, filters);

      if (results.length > 0) {
        payload.engine = name;
        payload.results = results;
        return { payload, isError: false };
      }
      // Empty answer: move on, no state change, no Fallback entry.
      emptyAnswerer = name;
    } catch (error) {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onUserAbort);
      if (cancelled || params.signal?.aborted) return { payload, isError: true };

      const failure = timedOut
        ? new EngineFailure(name, "network", `${name} timed out after ${ENGINE_BUDGET_MS}ms`)
        : error instanceof EngineFailure
          ? error
          : new EngineFailure(
              name,
              "network",
              error instanceof Error ? error.message : String(error),
            );
      applyEngineFailure(name, failure.kind, failure.message, failure.retryAfterMs);
      payload.fallbacks.push({ engine: name, kind: failure.kind, message: failure.message });
    }
  }

  if (payload.fallbacks.length === 0 && payload.tried.length === 0 && !emptyAnswerer) {
    // Nothing was attempted and nothing failed (every candidate was skipped,
    // e.g. nothing configured — S4 preserves the env-var listing for this
    // case): say what to set instead of failing with no Fallbacks at all.
    payload.fallbacks.push({
      engine: "auto",
      kind: "config",
      message: `No usable web search engine is configured; set ${webSearchEnvVarsToSet().join(", ")} or name a usable engine in WEB_SEARCH_ENGINES`,
    });
  }

  // S6 pinned semantics for a mixed fail+empty chain (no results anywhere):
  // success. #60 Payload: `engine` is "who answered, or null when every
  // Engine failed" and "An all-empty answer is a success with no results";
  // an Engine that answered empty did not fail, so the empty answerer is
  // `engine`, attempted failures remain in `fallbacks`, and rendering shows
  // "Answered by <empty> after <attempted failures>" then "No results found."
  if (emptyAnswerer) {
    payload.engine = emptyAnswerer;
    payload.results = [];
    return { payload, isError: false };
  }
  return { payload, isError: true };
}
