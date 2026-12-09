import { exaEngine, type WebEngine } from "./exa.js";

export type { EngineSearchRequest, WebEngine } from "./exa.js";
export { EngineFailure } from "./exa.js";

/**
 * The Engine registry, mirroring the academic Provider registry: one adapter
 * per Engine, registered here. The fallback chain (#64) and later Engines
 * (#70-#74) plug in by adding an entry; `auto` order is this array's order.
 */
export const ENGINES: readonly WebEngine[] = [exaEngine];

export const WEB_ENGINE_NAMES: string[] = ENGINES.map((engine) => engine.name);

/** Default `auto` order until WEB_SEARCH_ENGINES lands (#68). */
export const AUTO_ENGINE_NAMES: readonly string[] = WEB_ENGINE_NAMES;

const BY_NAME = new Map(ENGINES.map((engine) => [engine.name, engine]));

export function engineByName(name: string): WebEngine | undefined {
  return BY_NAME.get(name);
}
