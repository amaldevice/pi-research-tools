import type { Paper } from "../types.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// Crossref REST API — free, keyless (polite pool when CROSSREF_MAILTO is set)
// Docs: https://developer.crossref.org/docs/crossref-works
const CROSSREF_API = "https://api.crossref.org/works";
const SELECT = "DOI,title,author,abstract,published,issued,container-title,URL,score,link";

export async function crossrefSearch(
  query: string,
  opts: { numResults?: number }
): Promise<Paper[]> {
  const url = new URL(CROSSREF_API);
  url.searchParams.set("query.bibliographic", query);
  url.searchParams.set("rows", String(opts.numResults ?? 5));
  url.searchParams.set("select", SELECT);
  const mailto = process.env.CROSSREF_MAILTO;
  if (mailto) url.searchParams.set("mailto", mailto);

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS.crossref),
  });
  if (!res.ok) throw new Error(`Crossref ${res.status}`);

  return parseCrossrefResponse(await res.json(), opts.numResults ?? 5);
}

/** Map a Crossref works response to clean Paper records. No rendering here. */
export function parseCrossrefResponse(data: any, limit = 5): Paper[] {
  const items: any[] = data?.message?.items ?? [];
  const papers: Paper[] = [];

  for (const item of items.slice(0, limit)) {
    const title = clean(stripHtml(item.title?.[0] ?? ""));
    if (!title) continue;

    const doi = bareDoi(item.DOI);
    const authors: string[] = (item.author ?? [])
      .map((a: any) => clean([a.given, a.family].filter(Boolean).join(" ")))
      .filter(Boolean);
    const venue = clean(stripHtml(item["container-title"]?.[0] ?? "")) || undefined;
    const year = item.published?.["date-parts"]?.[0]?.[0] ?? item.issued?.["date-parts"]?.[0]?.[0];
    const abstract = clean(stripHtml(item.abstract ?? "")) || undefined;

    papers.push({
      title,
      url: doi ? `https://doi.org/${doi}` : String(item.URL ?? ""),
      ...(doi ? { doi } : {}),
      authors,
      ...(venue ? { venue } : {}),
      ...(typeof year === "number" ? { year } : {}),
      ...(abstract ? { abstract } : {}),
      providers: ["crossref"],
      ...(typeof item.score === "number" ? { score: item.score } : {}),
    });
  }

  return papers;
}

function bareDoi(doi?: string): string | undefined {
  if (!doi) return undefined;
  return doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, "") || undefined;
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (entity) => {
      const entities: Record<string, string> = {
        "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"',
        "&apos;": "'", "&nbsp;": " ", "&#39;": "'",
      };
      return entities[entity] ?? entity;
    });
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
