import type { Paper } from "../types.js";

export type AlphaSearchMode = "semantic" | "keyword" | "agentic" | "both" | "all";

// Undocumented, keyless alphaXiv search endpoint. No auth and no library dependency.
const ALPHAXIV_SEARCH_URL = "https://api.alphaxiv.org/search/v2/paper/fast";

interface AlphaXivRecord {
  link?: unknown;
  paperId?: unknown;
  title?: unknown;
  snippet?: unknown;
}

/** Map the keyless endpoint's [{link, paperId, title, snippet}] to clean Papers. Pure. */
export function parseAlphaXivPapers(data: unknown): Paper[] {
  if (!Array.isArray(data)) throw new Error("alphaXiv response is not a list");

  const papers: Paper[] = [];
  for (const entry of data as AlphaXivRecord[]) {
    if (!entry || typeof entry !== "object") continue;
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const url = typeof entry.link === "string" ? entry.link.trim() : "";
    if (!title || !url) continue;

    const abstract = typeof entry.snippet === "string" ? entry.snippet.trim() : "";
    const id = typeof entry.paperId === "string" ? entry.paperId : "";
    const arxivId = id.trim().match(/(?:arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?$/i)?.[1];

    papers.push({
      title,
      url,
      ...(arxivId ? { arxivId } : {}),
      authors: [],
      ...(abstract ? { abstract: abstract.slice(0, 400) } : {}),
      ...(abstract.length > 400 ? { abstractTruncated: true } : {}),
      providers: ["alphaxiv"],
    });
  }
  return papers;
}

export async function alphaxivSearch(
  query: string,
  opts: { mode?: AlphaSearchMode } = {},
): Promise<Paper[]> {
  const url = new URL(ALPHAXIV_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("includePrivate", "false");
  // Forwarded as advisory metadata: the keyless route returns one ranked list for every mode.
  url.searchParams.set("mode", opts.mode ?? "semantic");

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`alphaXiv ${res.status}`);

  return parseAlphaXivPapers(await res.json());
}
