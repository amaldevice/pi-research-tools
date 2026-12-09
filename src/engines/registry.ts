import { exaEngine, type WebEngine } from "./exa.js";
import { parallelEngine } from "./parallel.js";
import { tavilyEngine } from "./tavily.js";

export type { EngineFilterSupport, EngineSearchRequest, WebEngine } from "./exa.js";
export { EngineFailure } from "./exa.js";
export { resetEngineState } from "./state.js";

/**
 * The Engine registry, mirroring the academic Provider registry: one adapter
 * per Engine, registered here. Later Engines (#70-#74) plug in by adding an
 * entry; `auto` order is this array's order.
 */
export const ENGINES: readonly WebEngine[] = [exaEngine, tavilyEngine, parallelEngine];

export const WEB_ENGINE_NAMES: string[] = ENGINES.map((engine) => engine.name);

/** Default `auto` order until WEB_SEARCH_ENGINES lands (#68). */
export const AUTO_ENGINE_NAMES: readonly string[] = WEB_ENGINE_NAMES;

const BY_NAME = new Map(ENGINES.map((engine) => [engine.name, engine]));

export function engineByName(name: string): WebEngine | undefined {
  return BY_NAME.get(name);
}
