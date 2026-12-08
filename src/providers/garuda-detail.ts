const GARUDA_BASE = "https://garuda.kemdiktisaintek.go.id";

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

export interface GarudaDetail {
  garudaId: string;
  detailUrl: string;
  title: string;
  journalShort: string;
  journalVolume: string;
  journal: string;
  authors: string[];
  publishDate: string;
  abstract: string;
  doi: string;
  downloadOriginal: string;
  originalSource: string;
  fullPdf: string;
  googleScholar: string;
  citation: string;
  error?: string;
}

export function garudaIdFrom(idOrUrl: string): string {
  const m = idOrUrl.match(/\/documents\/detail\/(\d+)/);
  if (m) return m[1];
  const last = idOrUrl.split("/").pop()?.split("?")[0] ?? idOrUrl;
  return last;
}

export function garudaDetailUrl(idOrUrl: string): string {
  const s = idOrUrl.trim();
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  return `${GARUDA_BASE}/documents/detail/${s}`;
}

export function parseGarudaDetail(html: string, detailUrl: string): GarudaDetail {
  const id = garudaIdFrom(detailUrl);
  const empty = (): GarudaDetail => ({
    garudaId: id,
    detailUrl,
    title: "",
    journalShort: "",
    journalVolume: "",
    journal: "",
    authors: [],
    publishDate: "",
    abstract: "",
    doi: "",
    downloadOriginal: "",
    originalSource: "",
    fullPdf: "",
    googleScholar: "",
    citation: "",
  });

  const display = html.match(/<div[^>]*class="[^"]*article-display[^"]*"[\s\S]*$/i);
  if (!display) return empty();
  const block = display[0];

  const xmps = [...block.matchAll(/<xmp(?:[^>]*)>([\s\S]*?)<\/xmp>/gi)].map((m) =>
    stripTags(m[1]).trim(),
  );
  const journalShort = xmps[0] ?? "";
  const journalVolume = xmps[1] ?? "";

  const titleMatch = block.match(
    /<h3[^>]*class="[^"]*header[^"]*"[^>]*>\s*<xmp>([\s\S]*?)<\/xmp>/i,
  );
  const title = titleMatch ? stripTags(titleMatch[1]).trim() : "";

  const authors = [
    ...block.matchAll(/<a[^>]*href="[^"]*\/author\/view\/[^"]*"[^>]*>\s*<xmp>([\s\S]*?)<\/xmp>/gi),
  ]
    .map((m) => stripTags(m[1]).trim())
    .filter(Boolean);

  const dateMatch = block.match(/Publish Date\s*(?:<br\s*\/?>)?\s*([^<]+)/i);
  const publishDate = dateMatch ? stripTags(dateMatch[1]).trim() : "";

  const absMatch = block.match(
    /<xmp[^>]*class="[^"]*abstract-article[^"]*"[^>]*>([\s\S]*?)<\/xmp>/i,
  );
  const abstract = absMatch ? stripTags(absMatch[1]).trim() : "";

  let downloadOriginal = "";
  let originalSource = "";
  let fullPdf = "";
  let googleScholar = "";
  let doi = "";
  for (const m of html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1];
    const text = stripTags(m[2]).replace(/\s+/g, " ").trim();
    if (text.includes("Download Original")) downloadOriginal = href;
    else if (text.includes("Original Source")) originalSource = href;
    else if (text.includes("Full PDF")) fullPdf = href;
    else if (text.includes("Google Scholar")) googleScholar = href;
    else if (text.startsWith("DOI:")) doi = text.replace(/^DOI:\s*/, "").trim();
  }

  const journal = `${journalShort} ${journalVolume}`.trim();
  const authorText = authors.length
    ? authors.slice(0, 5).join(", ") + (authors.length > 5 ? ", et al." : "")
    : "Unknown author";
  const citation =
    `${authorText}. ${title || "Untitled"}. ${journal || "Unknown journal"}.` +
    (doi ? ` DOI: ${doi}.` : detailUrl ? ` ${detailUrl}` : "");

  return {
    garudaId: id,
    detailUrl,
    title,
    journalShort,
    journalVolume,
    journal,
    authors,
    publishDate,
    abstract,
    doi,
    downloadOriginal,
    originalSource,
    fullPdf,
    googleScholar,
    citation,
  };
}

export async function fetchGarudaDetail(idOrUrl: string): Promise<GarudaDetail> {
  const url = garudaDetailUrl(idOrUrl);
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 pi-research-tools/0.1",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(20_000),
    redirect: "follow",
  });
  if (!res.ok) {
    return { ...parseGarudaDetail("", url), error: `GARUDA ${res.status}` };
  }
  return parseGarudaDetail(await res.text(), res.url || url);
}

export function formatGarudaDetail(d: GarudaDetail): string {
  if (d.error && !d.title) return `Error: ${d.error}`;
  const lines = [
    `# ${d.title || "(no title)"}`,
    `GARUDA ID: ${d.garudaId}`,
    `URL: ${d.detailUrl}`,
    d.authors.length ? `Authors: ${d.authors.join("; ")}` : "",
    d.journal ? `Journal: ${d.journal}` : "",
    d.publishDate ? `Published: ${d.publishDate}` : "",
    d.doi ? `DOI: ${d.doi}` : "",
    d.fullPdf ? `PDF: ${d.fullPdf}` : "",
    d.originalSource ? `Original: ${d.originalSource}` : "",
    d.googleScholar ? `Scholar: ${d.googleScholar}` : "",
    d.citation ? `\nCitation: ${d.citation}` : "",
    d.abstract ? `\n## Abstract\n${d.abstract}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}
