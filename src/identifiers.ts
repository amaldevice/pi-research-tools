/**
 * Pure identifier detection for `paper_detail`. No network, no side effects:
 * callers decide what to fetch once the type is known.
 */
export type Identifier =
  | { type: "doi"; value: string }
  | { type: "arxiv"; value: string }
  | { type: "garuda"; value: string }
  | { type: "ieee"; value: string }
  | { type: "url"; value: string }
  | { type: "unknown"; message: string };

const DOI = /^10\.\d{4,9}\/\S+$/i;
const ARXIV_MODERN = /^\d{4}\.\d{4,5}$/;
const ARXIV_LEGACY = /^[a-z][a-z-]*(?:\.[a-z]{2})?\/\d{7}$/i;
const ARXIV_URL = /^https?:\/\/(?:www\.)?(?:export\.)?arxiv\.org\/(?:abs|pdf|html)\/(.+)$/i;
const GARUDA_URL =
  /^https?:\/\/(?:www\.)?garuda\.(?:kemdiktisaintek|ristekdikti)\.go\.id\/documents\/detail\/(\d+)/i;
const IEEE_URL = /^https?:\/\/(?:www\.)?ieeexplore\.ieee\.org\/document\/(\d+)(?:[/?#].*)?$/i;
const IEEE_PREFIX = /^ieee:\s*(\d+)$/i;

function unknown(input: string): Identifier {
  return {
    type: "unknown",
    message: `Cannot identify "${input}" as a DOI, arXiv id, GARUDA id/URL, ieee:<articleNumber> or an ieeexplore.ieee.org/document/<articleNumber> URL, or http(s) URL.`,
  };
}

function stripVersion(id: string): string {
  return id.replace(/v\d+$/i, "");
}

/**
 * Normalized DOI dedup key (F9): lowercase bare DOI — `doi:` prefix and
 * doi.org URL stripped via `normalizeDoi` when it parses, else the same
 * stripping applied bare (matches search.ts `paperKeys`).
 */
export function doiKey(doi: string): string {
  const normalized = normalizeDoi(doi);
  if (normalized) return normalized.toLowerCase();
  return doi
    .trim()
    .toLowerCase()
    .replace(/^doi:\s*\/?\/?/i, "")
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
}

/** Normalized arXiv id dedup key (F9): lowercase, version suffix stripped. */
export function arxivKey(id: string): string {
  return id.trim().toLowerCase().replace(/v\d+$/, "");
}

function isArxivId(value: string): boolean {
  return ARXIV_MODERN.test(value) || ARXIV_LEGACY.test(value);
}

/** Normalize a DOI that may carry a `doi:` prefix or a doi.org URL. */
export function normalizeDoi(value: string): string | undefined {
  const bare = value
    .trim()
    .replace(/^doi:\s*\/?\/?/i, "")
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
  return DOI.test(bare) ? bare : undefined;
}

export function detectIdentifier(input: string): Identifier {
  const s = input.trim();
  if (!s) return unknown(input);

  if (/^doi:/i.test(s)) {
    const doi = normalizeDoi(s);
    return doi ? { type: "doi", value: doi } : unknown(input);
  }

  if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(s)) {
    let decoded = s;
    try {
      decoded = decodeURIComponent(s);
    } catch {
      // A malformed percent-escape is still checked as-is below.
    }
    const doi = normalizeDoi(decoded);
    return doi ? { type: "doi", value: doi } : unknown(input);
  }

  if (DOI.test(s)) return { type: "doi", value: s };

  if (/^arxiv:/i.test(s)) {
    const value = stripVersion(s.replace(/^arxiv:\s*/i, ""));
    return isArxivId(value) ? { type: "arxiv", value } : unknown(input);
  }

  const arxivUrl = s.match(ARXIV_URL);
  if (arxivUrl) {
    const value = stripVersion(arxivUrl[1].split("?")[0].replace(/\.pdf$/i, ""));
    return isArxivId(value) ? { type: "arxiv", value } : unknown(input);
  }

  const bareArxiv = stripVersion(s);
  if (isArxivId(bareArxiv)) return { type: "arxiv", value: bareArxiv };

  const garudaUrl = s.match(GARUDA_URL);
  if (garudaUrl) return { type: "garuda", value: garudaUrl[1] };

  const ieeeUrl = s.match(IEEE_URL);
  if (ieeeUrl) return { type: "ieee", value: ieeeUrl[1] };

  // Bare IEEE article numbers need the explicit `ieee:` prefix (like `arxiv:`):
  // unprefixed digits already mean GARUDA below, and must not be hijacked.
  const ieeePrefix = s.match(IEEE_PREFIX);
  if (ieeePrefix) return { type: "ieee", value: ieeePrefix[1] };

  if (/^\d+$/.test(s)) return { type: "garuda", value: s };

  if (/^https?:\/\//i.test(s)) return { type: "url", value: s };

  return unknown(input);
}
