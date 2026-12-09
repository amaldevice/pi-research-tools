import { clean } from "../text.js";

/** Snippets are cut at 600 chars in every Engine adapter (#60). */
export const SNIPPET_MAX_CHARS = 600;

/** Cut a snippet to the shared 600-char cap, whitespace-cleaned. */
export function truncateSnippet(text: string): string {
  return clean(text).slice(0, SNIPPET_MAX_CHARS);
}

/**
 * Canonical dedup key for one Engine's result list (S1): scheme/host
 * lowercased, fragment and trailing slash dropped, default ports dropped.
 * Moved here from DuckDuckGo's adapter so every Engine dedups identically;
 * scheme stays significant (http and https do not collapse).
 */
export function canonicalUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    const port =
      parsed.port &&
      !(
        (parsed.protocol === "https:" && parsed.port === "443") ||
        (parsed.protocol === "http:" && parsed.port === "80")
      )
        ? `:${parsed.port}`
        : "";
    const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/$/, "") : parsed.pathname;
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${port}${path}${parsed.search}`;
  } catch {
    return url;
  }
}

/** A YYYY-MM-DD prefix from an Engine date field, when it carries one. */
export function publishedDateFrom(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : undefined;
}
