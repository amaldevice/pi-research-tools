import type { SearchResult, SearchResponse } from "../types.js";

// Semantic Scholar Graph API — free, keyless (rate-limited)
// Docs: https://api.semanticscholar.org/api-docs/graph
const S2_API = "https://api.semanticscholar.org/graph/v1/paper/search";

export async function semanticScholarSearch(
  query: string,
  opts: { numResults?: number }
): Promise<SearchResponse> {
  const url = new URL(S2_API);
  url.searchParams.set("query", query);
  url.searchParams.set("limit", String(opts.numResults ?? 5));
  url.searchParams.set(
    "fields",
    "title,abstract,url,year,citationCount,influentialCitationCount,authors,externalIds,venue,publicationTypes,openAccessPdf,tldr"
  );

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    if (res.status === 429) {
      return { provider: "semantic-scholar", query, results: [], error: "Semantic Scholar rate limit (429)" };
    }
    return { provider: "semantic-scholar", query, results: [], error: `Semantic Scholar ${res.status}` };
  }

  const data = await res.json() as any;
  const results: SearchResult[] = (data.data ?? []).map((p: any) => {
    const authors = (p.authors ?? []).slice(0, 5).map((a: any) => a.name).join(", ");
    const authorStr = authors ? ` — ${authors}${(p.authors?.length ?? 0) > 5 ? ` et al. (${p.authors.length} authors)` : ""}` : "";

    const meta: string[] = [];
    if (p.venue) meta.push(`Venue: ${p.venue}`);
    if (p.citationCount) meta.push(`Citations: ${p.citationCount}${p.influentialCitationCount ? ` (${p.influentialCitationCount} influential)` : ""}`);
    if (p.publicationTypes?.length) meta.push(`Type: ${p.publicationTypes.join(", ")}`);
    if (p.externalIds?.DOI) meta.push(`DOI: ${p.externalIds.DOI}`);
    if (p.externalIds?.ArXiv) meta.push(`arXiv: ${p.externalIds.ArXiv}`);
    if (p.openAccessPdf?.url) meta.push(`PDF: ${p.openAccessPdf.url}`);

    // TLDR — AI-generated summary
    const tldr = p.tldr?.text;

    const snippetParts = [tldr ? `TLDR: ${tldr}` : "", (p.abstract ?? "").slice(0, 600)];
    if (meta.length > 0) snippetParts.push(meta.join("\n"));
    const snippet = snippetParts.filter(Boolean).join("\n\n");

    return {
      title: (p.title ?? "") + authorStr,
      url: p.externalIds?.DOI ? `https://doi.org/${p.externalIds.DOI}` : (p.url ?? `https://www.semanticscholar.org/paper/${p.paperId}`),
      snippet,
      publishedAt: p.year ? String(p.year) : undefined,
      score: p.citationCount,
    };
  });

  return { provider: "semantic-scholar", query, results };
}
