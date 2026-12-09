import type { Paper } from "../types.js";
import { bareDoi, clean } from "../text.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// IEEE Xplore — internal REST API, keyless
// Source: ported from mcp-tools/server.py
const IEEE_SEARCH_URL = "https://ieeexplore.ieee.org/rest/search";

export async function ieeeSearch(
  query: string,
  opts: { numResults?: number; startYear?: number; endYear?: number; signal?: AbortSignal },
): Promise<Paper[]> {
  const payload: Record<string, unknown> = {
    newsearch: true,
    queryText: query,
    highlight: true,
    returnFacets: ["ALL"],
    returnType: "SEARCH",
    matchPubs: true,
  };

  if (opts.startYear && opts.endYear) {
    payload.ranges = [`${opts.startYear}_${opts.endYear}_Year`];
  } else if (opts.startYear) {
    payload.ranges = [`${opts.startYear}_${new Date().getFullYear() + 1}_Year`];
  }

  const timeoutSignal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS.ieee);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(IEEE_SEARCH_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/plain, */*",
      Origin: "https://ieeexplore.ieee.org",
      Referer: `https://ieeexplore.ieee.org/search/searchresult.jsp?newsearch=true&queryText=${encodeURIComponent(query)}`,
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) throw new Error(`IEEE ${res.status}`);

  return parseIeeeResponse(await res.json(), opts.numResults ?? 5);
}

export function ieeeDocumentUrl(articleNumber: string): string {
  return `https://ieeexplore.ieee.org/document/${articleNumber}`;
}

/** Text fields are only trusted when they are strings; anything else is ignored. */
function textField(value: unknown): string {
  return typeof value === "string" ? clean(value) : "";
}

/** Years are only trusted as a finite number or a numeric string. */
function yearField(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const year = Number(value);
    return Number.isFinite(year) ? year : undefined;
  }
  return undefined;
}

function authorNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const author of value) {
    const name =
      typeof author === "string"
        ? clean(author)
        : author && typeof author === "object"
          ? textField((author as Record<string, unknown>).preferredName) ||
            textField((author as Record<string, unknown>).name)
          : "";
    if (name) names.push(name);
  }
  return names;
}

/**
 * Map one IEEE record (rest/search or article-page metadata) to a Paper.
 * Returns undefined when there is no usable title. When `url` is omitted it is
 * derived from the record's articleNumber.
 */
export function ieeeRecordToPaper(
  record: Record<string, unknown>,
  url?: string,
): Paper | undefined {
  const title = textField(record.articleTitle) || textField(record.title);
  if (!title) return undefined;

  const doi = bareDoi(textField(record.doi) || undefined, true);
  const articleNumber = textField(record.articleNumber);
  const venue =
    textField(record.publicationTitle) ||
    textField(record.venue) ||
    textField(record.publication) ||
    undefined;
  const year = yearField(record.publicationYear) ?? yearField(record.year);
  const abstract = textField(record.abstract) || undefined;

  return {
    title,
    url: url ?? (articleNumber ? ieeeDocumentUrl(articleNumber) : ""),
    ...(doi ? { doi } : {}),
    authors: authorNames(record.authors),
    ...(venue ? { venue } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(abstract ? { abstract } : {}),
    providers: ["ieee"],
  };
}

/** Map an IEEE rest/search response to clean Paper records. No rendering here. */
export function parseIeeeResponse(data: any, limit = 5): Paper[] {
  const records: any[] = data?.records ?? [];
  const papers: Paper[] = [];

  for (const record of records.slice(0, limit)) {
    const paper = ieeeRecordToPaper(record);
    if (paper) papers.push(paper);
  }

  return papers;
}
