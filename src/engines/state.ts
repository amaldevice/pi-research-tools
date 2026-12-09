import type { EngineErrorKind } from "../types.js";

/**
 * The fallback state machine (ADR 0004): one fixed table maps each error kind
 * to a state and duration. In memory only; `no_key` is evaluated per call and
 * never stored. An expired cooldown returns to `ready` lazily on read.
 */
export type EngineStateName = "ready" | "no_key" | "cooling_down" | "disabled_for_session";

export interface EngineTransition {
  state: "cooling_down" | "disabled_for_session";
  durationMs?: number;
}

/** The authoritative transition table from ADR 0004. */
export function transitionForKind(
  kind: EngineErrorKind,
  retryAfterMs?: number,
): EngineTransition {
  switch (kind) {
    case "auth":
    case "config":
      return { state: "disabled_for_session" };
    case "quota":
      return { state: "cooling_down", durationMs: retryAfterMs ?? 3_600_000 };
    case "rate_limit":
      return {
        state: "cooling_down",
        durationMs: retryAfterMs !== undefined ? Math.min(retryAfterMs, 300_000) : 60_000,
      };
    case "blocked":
      return { state: "cooling_down", durationMs: 30 * 60_000 };
    case "transient":
    case "network":
      return { state: "cooling_down", durationMs: 30_000 };
  }
}

interface StoredEngineState {
  state: "cooling_down" | "disabled_for_session";
  kind: EngineErrorKind;
  message: string;
  until?: number;
}

const states = new Map<string, StoredEngineState>();

/** Current stored state, expiring a finished cooldown back to ready. */
export function engineState(name: string): StoredEngineState | undefined {
  const stored = states.get(name);
  if (!stored) return undefined;
  if (stored.state === "cooling_down" && stored.until !== undefined && Date.now() >= stored.until) {
    states.delete(name);
    return undefined;
  }
  return stored;
}

/** Apply the transition table for a failure. Success and empty answers never call this. */
export function applyEngineFailure(
  name: string,
  kind: EngineErrorKind,
  message: string,
  retryAfterMs?: number,
): void {
  const transition = transitionForKind(kind, retryAfterMs);
  states.set(name, {
    state: transition.state,
    kind,
    message,
    ...(transition.durationMs !== undefined ? { until: Date.now() + transition.durationMs } : {}),
  });
}

/** Test helper: forget every Engine's state (the one reset hook for the state machine). */
export function resetEngineState(): void {
  states.clear();
}
