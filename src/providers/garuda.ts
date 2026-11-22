import type { Paper } from "../types.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// GARUDA (Garba Rujukan Digital) — Indonesian academic database
// Keyless HTML scraping. Source: ported from mcp-tools/server.py
const GARUDA_BASE = "https://garuda.kemdiktisaintek.go.id";

export async function garudaSearch(
  query: string,
  opts: { numResults?: number; searchField?: string; yearFrom?: number; yearTo?: number; pdfOnly?: boolean }
): Promise<Paper[]> {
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
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS.garuda),
  });

  if (!res.ok) throw new Error(`GARUDA ${res.status}`);

  return parseGarudaHtml(await res.text(), opts.numResults ?? 5);
}

/** Map a GARUDA results page to clean Paper records. No rendering here. */
export function parseGarudaHtml(html: string, limit = 5): Paper[] {
  const papers: Paper[] = [];
  const items = html.split(/<div[^>]*class="[^"]*article-item[^"]*"/i).slice(1);

  for (const item of items.slice(0, limit)) {
    // GARUDA reorders anchor attributes between layouts, so read them from the
    // tag itself rather than assuming `class` comes before `href`.
    const anchors = [...item.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];

    // Title + detail URL
    const titleAnchor = anchors.find((m) => hasClass(m[1], "title-article"));
    const title = titleAnchor ? clean(stripTags(titleAnchor[2])) : "";
    if (!title) continue;
    const detailUrl = absoluteUrl(attr(titleAnchor![1], "href") ?? "");

    // Authors
    const authors = anchors
      .filter((m) => hasClass(m[1], "author-article"))
      .map((m) => clean(stripTags(m[2])))
      .filter(Boolean);

    // Journal from the subtitle xmp tags
    const subtitles = [...item.matchAll(/<xmp[^>]*class="[^"]*subtitle-article[^"]*"[^>]*>([\s\S]*?)<\/xmp>/gi)]
      .map((m) => clean(stripTags(m[1])));
    const venue = subtitles[0] || undefined;

    // Abstract
    const abstractMatch = item.match(/<xmp[^>]*class="[^"]*abstract-article[^"]*"[^>]*>([\s\S]*?)<\/xmp>/i);
    const abstract = abstractMatch ? clean(stripTags(abstractMatch[1])) : "";

    // DOI: keep articles without one, since dedup falls back to normalized title.
    const doi = bareDoi(item.match(/DOI:\s*([^\s<]+)/i)?.[1]);

    // PDF link
    const pdfAnchor = anchors.find((m) => /Full PDF/i.test(stripTags(m[2])));
    const pdfUrl = pdfAnchor ? attr(pdfAnchor[1], "href") : undefined;

    papers.push({
      title,
      url: detailUrl,
      ...(doi ? { doi } : {}),
      authors,
      ...(venue ? { venue } : {}),
      ...(abstract ? { abstract } : {}),
      ...(pdfUrl ? { pdfUrl: absoluteUrl(pdfUrl) } : {}),
      providers: ["garuda"],
    });
  }

  return papers;
}

function hasClass(attrs: string, name: string): boolean {
  return new RegExp(`class\\s*=\\s*"[^"]*${name}[^"]*"`, "i").test(attrs);
}

function attr(attrs: string, name: string): string | undefined {
  return attrs.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1];
}

function absoluteUrl(value: string): string {
  if (!value) return "";
  try {
    return new URL(value, GARUDA_BASE).toString();
  } catch {
    return value;
  }
}

function bareDoi(doi?: string): string | undefined {
  if (!doi) return undefined;
  return doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, "").replace(/[.,;)\]]+$/, "") || undefined;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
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
