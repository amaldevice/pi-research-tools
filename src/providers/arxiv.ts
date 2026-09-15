import type { SearchResult, SearchResponse } from "../types.js";

// arXiv API — free, keyless, XML Atom feed
// Docs: https://info.arxiv.org/help/api/user-manual.html
const ARXIV_API = "http://export.arxiv.org/api/query";

export async function arxivSearch(
  query: string,
  opts: { numResults?: number }
): Promise<SearchResponse> {
  const url = new URL(ARXIV_API);
  url.searchParams.set("search_query", `all:${query}`);
  url.searchParams.set("start", "0");
  url.searchParams.set("max_results", String(opts.numResults ?? 5));
  url.searchParams.set("sortBy", "relevance");

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/atom+xml" },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    return { provider: "arxiv", query, results: [], error: `arXiv ${res.status}` };
  }

  const xml = await res.text();
  const results = parseArxivXml(xml, opts.numResults ?? 5);
  return { provider: "arxiv", query, results };
}

function parseArxivXml(xml: string, limit: number): SearchResult[] {
  const results: SearchResult[] = [];
  const entries = xml.split("<entry>").slice(1);

  for (const entry of entries.slice(0, limit)) {
    const title = extractTag(entry, "title")?.replace(/\s+/g, " ").trim() ?? "";
    const summary = extractTag(entry, "summary")?.replace(/\s+/g, " ").trim() ?? "";
    const id = extractTag(entry, "id") ?? "";
    const published = extractTag(entry, "published");
    const updated = extractTag(entry, "updated");

    // Authors — full list with affiliation if present
    const authors = extractAuthors(entry);
    const authorStr = authors.length > 0
      ? ` — ${authors.slice(0, 5).map((a) => a.name).join(", ")}${authors.length > 5 ? ` et al. (${authors.length} authors)` : ""}`
      : "";

    // DOI — from arxiv:doi tag or journal_ref
    const doi = extractTag(entry, "arxiv:doi");
    const journalRef = extractTag(entry, "arxiv:journal_ref");
    const primaryCategory = entry.match(/<arxiv:primary_term[^>]*>([^<]+)<\/arxiv:primary_term>/)?.[1]
      ?? entry.match(/<category[^>]+term="([^"]+)"/)?.[1];
    const comment = extractTag(entry, "arxiv:comment");

    // PDF link
    const pdfUrl = entry.match(/<link[^>]+title="pdf"[^>]+href="([^"]+)"/)?.[1]
      ?? entry.match(/<link[^>]+href="([^"]+)"[^>]+title="pdf"/)?.[1];

    // Build metadata lines
    const meta: string[] = [];
    if (primaryCategory) meta.push(`Category: ${primaryCategory}`);
    if (journalRef) meta.push(`Journal: ${journalRef}`);
    if (doi) meta.push(`DOI: ${doi}`);
    if (comment) meta.push(`Comment: ${comment.slice(0, 200)}`);
    if (pdfUrl) meta.push(`PDF: ${pdfUrl}`);
    if (updated && updated !== published) meta.push(`Updated: ${updated.slice(0, 10)}`);

    const snippet = summary.slice(0, 800) + (meta.length > 0 ? `\n\n${meta.join("\n")}` : "");

    if (title && id) {
      results.push({
        title: title + authorStr,
        url: doi ? `https://doi.org/${doi}` : id,
        snippet,
        publishedAt: published?.slice(0, 10),
      });
    }
  }

  return results;
}

function extractAuthors(entry: string): Array<{ name: string; affiliation?: string }> {
  const authors: Array<{ name: string; affiliation?: string }> = [];
  // Match <author><name>...</name><arxiv:affiliation>...</arxiv:affiliation></author>
  const authorBlocks = entry.split("<author>").slice(1);
  for (const block of authorBlocks) {
    const name = block.match(/<name>([^<]+)<\/name>/)?.[1];
    const affiliation = block.match(/<arxiv:affiliation[^>]*>([^<]+)<\/arxiv:affiliation>/)?.[1];
    if (name) authors.push({ name: name.trim(), affiliation: affiliation?.trim() });
  }
  return authors;
}

function extractTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1].trim() : undefined;
}
