import type { SearchResult, SearchResponse } from "../types.js";

// OpenAlex API — free, keyless, 250M+ scholarly works
// Docs: https://docs.openalex.org/
const OPENALEX_API = "https://api.openalex.org/works";

export async function openalexSearch(
  query: string,
  opts: { numResults?: number }
): Promise<SearchResponse> {
  const url = new URL(OPENALEX_API);
  url.searchParams.set("search", query);
  url.searchParams.set("per_page", String(opts.numResults ?? 5));
  url.searchParams.set(
    "select",
    "id,title,doi,publication_year,publication_date,cited_by_count,authorships,abstract_inverted_index,type,primary_location,open_access,topics,keywords,sustainable_development_goals"
  );

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    return { provider: "openalex", query, results: [], error: `OpenAlex ${res.status}` };
  }

  const data = await res.json() as any;
  const results: SearchResult[] = (data.results ?? []).map((w: any) => {
    // Authors with institutions and corresponding flag
    const authorships = (w.authorships ?? []).slice(0, 5).map((a: any) => {
      const name = a.author?.display_name ?? "";
      const inst = a.institutions?.[0]?.display_name;
      const corresponding = a.is_corresponding ? " (corresponding)" : "";
      return inst ? `${name} [${inst}]${corresponding}` : `${name}${corresponding}`;
    });
    const authorStr = authorships.length > 0
      ? ` — ${authorships.join(", ")}${(w.authorships?.length ?? 0) > 5 ? ` et al. (${w.authorships.length} authors)` : ""}`
      : "";

    // Metadata
    const meta: string[] = [];
    const venue = w.primary_location?.source?.display_name;
    if (venue) meta.push(`Venue: ${venue}`);
    if (w.cited_by_count) meta.push(`Citations: ${w.cited_by_count}`);
    if (w.type) meta.push(`Type: ${w.type}`);
    if (w.doi) meta.push(`DOI: ${w.doi}`);
    if (w.open_access?.oa_url) meta.push(`Open Access: ${w.open_access.oa_url}`);
    if (w.topics?.length) {
      meta.push(`Topics: ${w.topics.slice(0, 3).map((t: any) => t.display_name).join("; ")}`);
    }
    if (w.keywords?.length) {
      meta.push(`Keywords: ${w.keywords.slice(0, 5).map((k: any) => k.display_name).join(", ")}`);
    }
    if (w.sustainable_development_goals?.length) {
      meta.push(`SDGs: ${w.sustainable_development_goals.slice(0, 3).map((g: any) => g.display_name).join("; ")}`);
    }

    const abstract = reconstructAbstract(w.abstract_inverted_index);
    const snippetParts = [abstract.slice(0, 600)];
    if (meta.length > 0) snippetParts.push(meta.join("\n"));

    return {
      title: (w.title ?? "") + authorStr,
      url: w.doi ?? w.id,
      snippet: snippetParts.filter(Boolean).join("\n\n"),
      publishedAt: w.publication_date ?? (w.publication_year ? String(w.publication_year) : undefined),
      score: w.cited_by_count,
    };
  });

  return { provider: "openalex", query, results };
}

/** OpenAlex returns abstract as inverted index: {word: [positions]}. Reconstruct it. */
function reconstructAbstract(inverted?: Record<string, number[]>): string {
  if (!inverted) return "";
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions) pairs.push([pos, word]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map(([, w]) => w).join(" ");
}
