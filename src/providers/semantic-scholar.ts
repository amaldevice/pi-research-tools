import type { Paper } from "../types.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// Semantic Scholar Graph API — free, keyless (rate-limited)
// Docs: https://api.semanticscholar.org/api-docs/graph
const S2_API = "https://api.semanticscholar.org/graph/v1/paper/search";
const FIELDS = "title,abstract,url,year,venue,authors,externalIds,openAccessPdf,tldr";

export async function semanticScholarSearch(
  query: string,
  opts: { numResults?: number }
): Promise<Paper[]> {
  const url = new URL(S2_API);
  url.searchParams.set("query", query);
  url.searchParams.set("limit", String(opts.numResults ?? 5));
  url.searchParams.set("fields", FIELDS);

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS["semantic-scholar"]),
  });
  if (!res.ok) {
    if (res.status === 429) throw new Error("Semantic Scholar rate limit (429)");
    throw new Error(`Semantic Scholar ${res.status}`);
  }

  return parseSemanticScholarResponse(await res.json(), opts.numResults ?? 5);
}

/** Map a Semantic Scholar search response to clean Paper records. No rendering here. */
export function parseSemanticScholarResponse(data: any, limit = 5): Paper[] {
  const items: any[] = data?.data ?? [];
  const papers: Paper[] = [];

  for (const item of items.slice(0, limit)) {
    const title = clean(item.title ?? "");
    if (!title) continue;

    const doi = bareDoi(item.externalIds?.DOI);
    const arxivId = bareArxivId(item.externalIds?.ArXiv);
    const authors: string[] = (item.authors ?? [])
      .map((a: any) => clean(a.name ?? ""))
      .filter(Boolean);
    // tldr.text is an AI-generated summary; use it only when the paper has no abstract.
    const abstract = clean(item.abstract ?? "") || clean(item.tldr?.text ?? "") || undefined;
    const venue = clean(item.venue ?? "") || undefined;
    const year = item.year;
    const pdfUrl = clean(item.openAccessPdf?.url ?? "") || undefined;
    const pageUrl = clean(item.url ?? "") ||
      (item.paperId ? `https://www.semanticscholar.org/paper/${item.paperId}` : "");

    // Deliberately no citationCount: OpenAlex is the single citation-count authority.
    papers.push({
      title,
      url: doi ? `https://doi.org/${doi}` : pageUrl,
      ...(doi ? { doi } : {}),
      ...(arxivId ? { arxivId } : {}),
      authors,
      ...(venue ? { venue } : {}),
      ...(Number.isFinite(year) ? { year: year as number } : {}),
      ...(abstract ? { abstract } : {}),
      ...(pdfUrl ? { pdfUrl } : {}),
      providers: ["semantic-scholar"],
    });
  }

  return papers;
}

function bareArxivId(raw?: string): string | undefined {
  if (!raw) return undefined;
  return clean(raw).replace(/v\d+$/, "") || undefined;
}

function bareDoi(doi?: string): string | undefined {
  if (!doi) return undefined;
  return doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, "") || undefined;
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
