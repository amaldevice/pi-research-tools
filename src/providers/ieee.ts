import type { Paper } from "../types.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// IEEE Xplore — internal REST API, keyless
// Source: ported from mcp-tools/server.py
const IEEE_SEARCH_URL = "https://ieeexplore.ieee.org/rest/search";

export async function ieeeSearch(
  query: string,
  opts: { numResults?: number; startYear?: number; endYear?: number }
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
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS.ieee),
  });

  if (!res.ok) throw new Error(`IEEE ${res.status}`);

  return parseIeeeResponse(await res.json(), opts.numResults ?? 5);
}

/** Map an IEEE rest/search response to clean Paper records. No rendering here. */
export function parseIeeeResponse(data: any, limit = 5): Paper[] {
  const records: any[] = data?.records ?? [];
  const papers: Paper[] = [];

  for (const record of records.slice(0, limit)) {
    const title = clean(record.articleTitle ?? "");
    if (!title) continue;

    const authors: string[] = (record.authors ?? [])
      .map((author: any) => clean(author?.preferredName ?? ""))
      .filter(Boolean);
    const doi = bareDoi(record.doi);
    const articleNumber = clean(String(record.articleNumber ?? ""));
    const year = record.publicationYear;
    const venue = clean(record.publicationTitle ?? "") || undefined;
    const abstract = clean(record.abstract ?? "") || undefined;

    papers.push({
      title,
      url: articleNumber ? `https://ieeexplore.ieee.org/document/${articleNumber}` : "",
      ...(doi ? { doi } : {}),
      authors,
      ...(venue ? { venue } : {}),
      ...(Number.isFinite(year) ? { year: year as number } : {}),
      ...(abstract ? { abstract } : {}),
      providers: ["ieee"],
    });
  }

  return papers;
}

function bareDoi(doi?: string): string | undefined {
  if (!doi) return undefined;
  return doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, "").replace(/[.,;)\]]+$/, "") || undefined;
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
