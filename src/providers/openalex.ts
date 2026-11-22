import type { Paper } from "../types.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// OpenAlex API — free, keyless (api_key when OPENALEX_API_KEY is set)
// Docs: https://docs.openalex.org/
const OPENALEX_API = "https://api.openalex.org/works";
const SELECT = "id,title,doi,publication_year,cited_by_count,authorships,abstract_inverted_index,primary_location,open_access";

export async function openalexSearch(
  query: string,
  opts: { numResults?: number }
): Promise<Paper[]> {
  const url = new URL(OPENALEX_API);
  url.searchParams.set("search", query);
  url.searchParams.set("per_page", String(opts.numResults ?? 5));
  url.searchParams.set("select", SELECT);
  const apiKey = process.env.OPENALEX_API_KEY;
  if (apiKey) url.searchParams.set("api_key", apiKey);

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS.openalex),
  });
  if (!res.ok) throw new Error(`OpenAlex ${res.status}`);

  return parseOpenAlexResponse(await res.json(), opts.numResults ?? 5);
}

/** Map an OpenAlex works response to clean Paper records. No rendering here. */
export function parseOpenAlexResponse(data: any, limit = 5): Paper[] {
  const works: any[] = data?.results ?? [];
  const papers: Paper[] = [];

  for (const work of works.slice(0, limit)) {
    const title = clean(work.title ?? "");
    if (!title) continue;

    const doi = bareDoi(work.doi);
    const authors: string[] = (work.authorships ?? [])
      .map((a: any) => clean(a.author?.display_name ?? ""))
      .filter(Boolean);
    const abstract = reconstructAbstract(work.abstract_inverted_index);
    const venue = clean(work.primary_location?.source?.display_name ?? "") || undefined;
    const year = work.publication_year;
    const pdfUrl = clean(work.open_access?.oa_url ?? "") || undefined;
    const citationCount = work.cited_by_count;

    papers.push({
      title,
      url: doi ? `https://doi.org/${doi}` : String(work.id ?? ""),
      ...(doi ? { doi } : {}),
      authors,
      ...(venue ? { venue } : {}),
      ...(Number.isFinite(year) ? { year: year as number } : {}),
      ...(abstract ? { abstract } : {}),
      ...(pdfUrl ? { pdfUrl } : {}),
      ...(Number.isFinite(citationCount) ? { citationCount: citationCount as number } : {}),
      providers: ["openalex"],
    });
  }

  return papers;
}

/** Reconstruct an abstract from OpenAlex's {word: [positions]} inverted index. */
export function reconstructAbstract(inverted?: Record<string, number[]>): string {
  if (!inverted) return "";
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions) {
      if (Number.isFinite(pos)) pairs.push([pos, word]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map(([, word]) => word).join(" ");
}

function bareDoi(doi?: string): string | undefined {
  if (!doi) return undefined;
  return doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, "") || undefined;
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
