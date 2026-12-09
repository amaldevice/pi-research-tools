import { extractHtmlToMarkdown } from "./html-markdown.js";
import { MAX_BODY_BYTES, safeFetch, type BlockedAddressCheck } from "./http-client.js";

/** Thin-page threshold (F10): under 200 extracted chars is a thin page. */
export const THIN_PAGE_CHARS = 200;

/** PDF-specific caps (spec #60 pipeline step 5): 20 MB body, at most 100 pages. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_PAGES = 100;

/** The whole extracted page, with no `maxChars` cut applied. */
export interface FullTextPage {
  title: string;
  text: string;
  contentType: string;
  finalUrl: string;
}

export interface ReadFullTextPageOptions {
  /** Injectable blocked-address check; defaults to the public-address policy. */
  isBlockedAddress?: BlockedAddressCheck;
  /**
   * Per-call wall-clock deadline in ms (connect + redirects + body).
   * Defaults to the single 30s clock in `safeFetch`.
   */
  timeoutMs?: number;
  /** Post-decompression byte cap override for every route; defaults to 5 MB (text) / 20 MB (PDF). */
  maxBytes?: number;
  signal?: AbortSignal;
}

/**
 * Media type from a Content-Type header value, lowercased and without
 * parameters. A missing/empty header stays "" (S7): pipeline step 7 routes
 * only known text types, and anything else — including "(missing)" — is an
 * error naming the content type, never a silent text/plain default.
 */
export function mediaTypeOf(header: string | undefined): string {
  return (header ?? "").split(";")[0].trim().toLowerCase();
}

function decodeBody(body: Buffer, header: string | undefined): string {
  const charset = /charset=([^;\s]+)/i.exec(header ?? "")?.[1];
  try {
    return new TextDecoder(charset, { fatal: false }).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

/**
 * Route a fetched body by content type (spec #60 pipeline step 7). Text-like
 * types pass through as text; HTML/XHTML go through the extraction stack.
 * PDFs are read as plain text via unpdf, imported lazily so the reader loads
 * only when a PDF arrives. Anything else is an error naming the content type.
 */
async function textFromBody(
  mediaType: string,
  header: string | undefined,
  body: Buffer,
  finalUrl: string,
): Promise<{ text: string; title: string }> {
  if (mediaType === "text/html" || mediaType === "application/xhtml+xml") {
    return extractHtmlToMarkdown(decodeBody(body, header), finalUrl);
  }
  if (mediaType === "application/pdf") {
    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(body));
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(`PDF exceeds the ${MAX_PDF_PAGES}-page cap (${pdf.numPages} pages)`);
    }
    const { text } = await extractText(pdf, { mergePages: true });
    return { text, title: "" };
  }
  const isText =
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/xml" ||
    mediaType.endsWith("+json") ||
    mediaType.endsWith("+xml");
  if (!isText) {
    throw new Error(`Unsupported content type: ${mediaType === "" ? "(missing)" : mediaType}`);
  }
  const text = decodeBody(body, header);
  const title = mediaType === "text/markdown" ? (/^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? "") : "";
  return { text, title };
}

/**
 * Shared internal full-text page read: fetch `url` through the safety
 * pipeline (address blocking, redirect limit, byte caps, deadline and
 * cancellation, per ADR 0005) and return the whole extracted Markdown —
 * title, text, contentType and finalUrl — with no `maxChars` cut, even when
 * the text is longer than the 100,000-character `fetch_page` maximum.
 * `fetch_page` applies its own cut on top of this read.
 */
export async function readFullTextPage(
  url: string,
  options: ReadFullTextPageOptions = {},
): Promise<FullTextPage> {
  const fetched = await safeFetch(url, {
    isBlockedAddress: options.isBlockedAddress,
    timeoutMs: options.timeoutMs,
    // Cap by route: the content type is known from the response headers
    // before the body streams in (spec pipeline step 5).
    maxBytes:
      options.maxBytes ??
      ((contentType) =>
        mediaTypeOf(contentType) === "application/pdf" ? MAX_PDF_BYTES : MAX_BODY_BYTES),
    signal: options.signal,
  });
  const rawContentType = fetched.headers["content-type"];
  const header = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
  const mediaType = mediaTypeOf(header);
  const { text, title } = await textFromBody(mediaType, header, fetched.body, fetched.finalUrl);
  return { title, text, contentType: mediaType, finalUrl: fetched.finalUrl };
}
