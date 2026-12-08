import type { ProviderError } from "./types.js";

/** One message from an unknown thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The shared `Error: [provider] message` line used by every rendering. */
export function renderErrors(errors: ProviderError[]): string[] {
  return errors.map((error) => `Error: [${error.provider}] ${error.message}`);
}

/** The shared failure return shape for tools that cannot produce a payload. */
export function fail(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: undefined,
    isError: true as const,
    details: {},
  };
}
