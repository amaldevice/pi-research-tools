/** Shared string helpers for provider parsers. Pure: no network, no rendering. */

/** Collapse runs of whitespace and trim, exactly as every parser did before. */
export function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Strip a doi.org URL prefix. GARUDA and IEEE fields also carry trailing
 * punctuation, so those callers opt into removing it.
 */
export function bareDoi(value?: string, stripTrailingPunctuation = false): string | undefined {
  if (!value) return undefined;
  let bare = value.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, "");
  if (stripTrailingPunctuation) bare = bare.replace(/[.,;)\]]+$/, "");
  return bare || undefined;
}

/** Bare DOI from user input: also accepts `doi:` and scheme-less doi.org URLs. */
export function doiFromInput(value: string): string {
  return value.trim().replace(/^(?:(?:https?:\/\/)?(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
}
