import { duckduckgoEngine } from "./duckduckgo.js";
import { exaEngine, type WebEngine } from "./exa.js";
import { parallelEngine } from "./parallel.js";
import { searxngEngine } from "./searxng.js";
import { tavilyEngine } from "./tavily.js";
import { tinyfishEngine } from "./tinyfish.js";

export type { EngineFilterSupport, EngineSearchRequest, WebEngine } from "./exa.js";
export { EngineFailure } from "./exa.js";
export { resetEngineState } from "./state.js";

/**
 * The Engine registry, mirroring the academic Provider registry: one adapter
 * per Engine, registered here. Later Engines (#70-#74) plug in by adding an
 * adapter below; the declared default order and WEB_SEARCH_ENGINES parsing
 * are generic over registered names, so no ordering code changes then.
 */
export const ENGINES: readonly WebEngine[] = [
  exaEngine,
  tavilyEngine,
  parallelEngine,
  tinyfishEngine,
  searxngEngine,
  // Registered (so `engine: "duckduckgo"` and a WEB_SEARCH_ENGINES listing run
  // it) but excluded from DEFAULT_AUTO_ENGINE_NAMES below: opt-in only (#74).
  duckduckgoEngine,
];

export const WEB_ENGINE_NAMES: string[] = ENGINES.map((engine) => engine.name);

/**
 * The full default `auto` order (#68, spec #60): keyed Engines first
 * (Exa, Tavily, Parallel, TinyFish), then keyless (SearXNG, Exa MCP).
 * DuckDuckGo is opt-in only and deliberately excluded. Adapters for
 * Exa MCP lands in #73; until it registers,
 * `resolveAutoCandidates` simply does not try them.
 */
export const DEFAULT_AUTO_ENGINE_NAMES: readonly string[] = [
  "exa",
  "tavily",
  "parallel",
  "tinyfish",
  "searxng",
  "exa-mcp",
];

/** Every Engine name the spec defines, including opt-in DuckDuckGo (#74). */
export const KNOWN_WEB_ENGINE_NAMES: readonly string[] = [
  ...DEFAULT_AUTO_ENGINE_NAMES,
  "duckduckgo",
];

/** Env var each known Engine reads (absent for keyless Exa MCP / DuckDuckGo). */
export const ENGINE_ENV_VARS: Readonly<Record<string, string | undefined>> = {
  exa: "EXA_API_KEY",
  tavily: "TAVILY_API_KEY",
  parallel: "PARALLEL_API_KEY",
  tinyfish: "TINYFISH_API_KEY",
  searxng: "SEARXNG_URL",
  "exa-mcp": undefined,
  duckduckgo: undefined,
};

/** Back-compat alias: the declared default order (see DEFAULT_AUTO_ENGINE_NAMES). */
export const AUTO_ENGINE_NAMES: readonly string[] = DEFAULT_AUTO_ENGINE_NAMES;

const BY_NAME = new Map(ENGINES.map((engine) => [engine.name, engine]));

export function engineByName(name: string): WebEngine | undefined {
  return BY_NAME.get(name);
}

/**
 * Parse `WEB_SEARCH_ENGINES`: comma-separated, trimmed, lowercased,
 * empties dropped, duplicates removed (first occurrence wins). A blank or
 * unset value returns undefined, meaning "use the default order".
 */
export function parseWebSearchEngines(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const seen = new Set<string>();
  const names: string[] = [];
  for (const token of raw.split(",")) {
    const name = token.trim().toLowerCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names.length > 0 ? names : undefined;
}

/**
 * The `auto` candidates for one call, read from the environment every call:
 * `WEB_SEARCH_ENGINES` when set (it replaces both order and membership),
 * else the default order. Known-but-unregistered Engines (adapters landing
 * in #70-#74) are silently dropped, so they never appear in `tried` or
 * `fallbacks` before their ticket lands; unknown names are kept so the
 * chain reports them as a `config` Fallback instead of crashing.
 */
export function resolveAutoCandidates(
  raw: string | undefined = process.env.WEB_SEARCH_ENGINES,
): string[] {
  const requested = parseWebSearchEngines(raw) ?? [...DEFAULT_AUTO_ENGINE_NAMES];
  return requested.filter((name) => !KNOWN_WEB_ENGINE_NAMES.includes(name) || BY_NAME.has(name));
}

/** Distinct env vars a user can set to make a known Engine usable (for setup errors). */
export function webSearchEnvVarsToSet(): string[] {
  const vars = new Set<string>();
  for (const name of KNOWN_WEB_ENGINE_NAMES) {
    const envVar = ENGINE_ENV_VARS[name] ?? BY_NAME.get(name)?.envVar;
    if (envVar) vars.add(envVar);
  }
  return [...vars];
}
