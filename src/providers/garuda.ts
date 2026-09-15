import type { SearchResult, SearchResponse } from "../types.js";

// GARUDA (Garba Rujukan Digital) — Indonesian academic database
// Keyless HTML scraping. Source: ported from mcp-tools/server.py
const GARUDA_BASE = "https://garuda.kemdiktisaintek.go.id";

export async function garudaSearch(
  query: string,
  opts: { numResults?: number; searchField?: string; yearFrom?: number; yearTo?: number; pdfOnly?: boolean }
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: query, page: "1" });
  if (opts.searchField) params.set("select", opts.searchField);
  if (opts.yearFrom) params.set("from", String(opts.yearFrom));
  if (opts.yearTo) params.set("to", String(opts.yearTo));
  if (opts.pdfOnly) params.set("pdf", "1");

  const res = await fetch(`${GARUDA_BASE}/documents?${params}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 mimo-web-search/0.7",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    return { provider: "garuda", query, results: [], error: `GARUDA ${res.status}` };
  }

  const html = await res.text();
  const results = parseGarudaHtml(html, opts.numResults ?? 5);
  return { provider: "garuda", query, results };
}

function parseGarudaHtml(html: string, limit: number): SearchResult[] {
  const results: SearchResult[] = [];
  // Split by article items
  const items = html.split(/<div[^>]*class="[^"]*article-item[^"]*"/i).slice(1);

  for (const item of items.slice(0, limit)) {
    // Title + detail URL
    const titleMatch = item.match(/<a[^>]*class="[^"]*title-article[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
    const title = titleMatch ? stripTags(titleMatch[2]).trim() : "";
    const detailUrl = titleMatch ? new URL(titleMatch[1], GARUDA_BASE).toString() : "";

    // Authors
    const authors = [...item.matchAll(/<a[^>]*class="[^"]*author-article[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => stripTags(m[1]).trim());

    // Journal + publisher from subtitle xmp tags
    const subtitles = [...item.matchAll(/<xmp[^>]*class="[^"]*subtitle-article[^"]*"[^>]*>([\s\S]*?)<\/xmp>/gi)]
      .map((m) => stripTags(m[1]).trim());
    const journal = subtitles[0] ?? "";
    const publisher = subtitles[1] ?? "";

    // Abstract
    const abstractMatch = item.match(/<xmp[^>]*class="[^"]*abstract-article[^"]*"[^>]*>([\s\S]*?)<\/xmp>/i);
    const abstract = abstractMatch ? stripTags(abstractMatch[1]).trim() : "";

    // DOI
    const doiMatch = item.match(/DOI:\s*([^\s<]+)/i);
    const doi = doiMatch?.[1] ?? "";

    // PDF link
    const pdfMatch = item.match(/<a[^>]*href="([^"]*)"[^>]*>[^<]*Full PDF[^<]*<\/a>/i);
    const pdfUrl = pdfMatch?.[1] ?? "";

    if (title) {
      const authorStr = authors.length > 0
        ? ` — ${authors.slice(0, 3).join(", ")}${authors.length > 3 ? " et al." : ""}`
        : "";
      const meta: string[] = [];
      if (journal) meta.push(`Journal: ${journal}`);
      if (publisher) meta.push(`Publisher: ${publisher}`);
      if (doi) meta.push(`DOI: ${doi}`);
      if (pdfUrl) meta.push(`PDF: ${pdfUrl.startsWith("http") ? pdfUrl : GARUDA_BASE + pdfUrl}`);

      results.push({
        title: title + authorStr,
        url: detailUrl,
        snippet: [abstract.slice(0, 500), meta.length > 0 ? meta.join("\n") : ""].filter(Boolean).join("\n\n"),
      });
    }
  }

  return results;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}
