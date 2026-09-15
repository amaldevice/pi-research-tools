import type { SearchResult, SearchResponse } from "../types.js";

// IEEE Xplore — internal REST API, keyless
// Source: ported from mcp-tools/server.py
const IEEE_SEARCH_URL = "https://ieeexplore.ieee.org/rest/search";

export async function ieeeSearch(
  query: string,
  opts: { numResults?: number; startYear?: number; endYear?: number }
): Promise<SearchResponse> {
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
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    return { provider: "ieee", query, results: [], error: `IEEE ${res.status}` };
  }

  const data = await res.json() as any;
  const records = data.records ?? [];
  const limit = opts.numResults ?? 5;

  const results: SearchResult[] = records.slice(0, limit).map((r: any) => {
    const authors = (r.authors ?? []).slice(0, 5).map((a: any) => a.preferredName).filter(Boolean);
    const authorStr = authors.length > 0
      ? ` — ${authors.join(", ")}${(r.authors?.length ?? 0) > 5 ? " et al." : ""}`
      : "";
    const articleNumber = r.articleNumber ?? "";
    const meta: string[] = [];
    if (r.publicationTitle) meta.push(`Publication: ${r.publicationTitle}`);
    if (r.publicationYear) meta.push(`Year: ${r.publicationYear}`);
    if (r.doi) meta.push(`DOI: ${r.doi}`);

    return {
      title: (r.articleTitle ?? "") + authorStr,
      url: articleNumber ? `https://ieeexplore.ieee.org/document/${articleNumber}` : "",
      snippet: [(r.abstract ?? "").slice(0, 500), meta.length > 0 ? meta.join("\n") : ""].filter(Boolean).join("\n\n"),
      publishedAt: r.publicationYear ? String(r.publicationYear) : undefined,
    };
  });

  return { provider: "ieee", query, results };
}
