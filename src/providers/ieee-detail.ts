import type { Paper } from "../types.js";
import { bareDoi, clean } from "../text.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// IEEE Xplore article page — best-effort, like the REST search in ieee.ts.
// The abstract lives in an undocumented embedded blob:
//   xplGlobal.document.metadata = {...};
// Terms of use for the page fetch were not verified; keep it to paper_detail only.

export function ieeeDocumentUrl(articleNumber: string): string {
  return `https://ieeexplore.ieee.org/document/${articleNumber}`;
}

/**
 * Extract the balanced JSON object assigned to `xplGlobal.document.metadata`.
 * String-aware brace counting (quotes and backslash escapes) so braces or
 * quotes inside string values cannot truncate the object early.
 */
export function extractIeeeMetadata(html: string): Record<string, unknown> {
  const marker = "xplGlobal.document.metadata";
  const at = html.indexOf(marker);
  if (at === -1) throw new Error("IEEE page has no xplGlobal.document.metadata blob");
  const eq = html.indexOf("=", at + marker.length);
  const start = eq === -1 ? -1 : html.indexOf("{", eq + 1);
  if (start === -1) throw new Error("IEEE page metadata blob is missing its JSON object");

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(html.slice(start, i + 1));
        } catch (error) {
          throw new Error(`IEEE page metadata is not valid JSON: ${String(error)}`);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("IEEE page metadata is not a JSON object");
        }
        return parsed as Record<string, unknown>;
      }
    }
  }
  throw new Error("IEEE page metadata blob is truncated");
}

/** Map one metadata blob onto a Paper, reusing parseIeeeResponse's field names. */
export function ieeeMetadataToPaper(
  metadata: Record<string, unknown>,
  articleNumber: string,
): Paper {
  const title = clean(String(metadata.articleTitle ?? metadata.title ?? ""));
  if (!title) throw new Error("IEEE page metadata has no article title");

  const abstract = clean(String(metadata.abstract ?? ""));
  if (!abstract) throw new Error("IEEE page metadata has no abstract");

  const rawAuthors: unknown[] = Array.isArray(metadata.authors) ? metadata.authors : [];
  const authors = rawAuthors
    .map((author) =>
      clean(
        typeof author === "string"
          ? author
          : String((author as any)?.preferredName ?? (author as any)?.name ?? ""),
      ),
    )
    .filter(Boolean);

  const doi = bareDoi(typeof metadata.doi === "string" ? metadata.doi : undefined, true);
  const venue =
    clean(String(metadata.publicationTitle ?? metadata.venue ?? metadata.publication ?? "")) ||
    undefined;
  const yearRaw = metadata.publicationYear ?? metadata.year;
  const year = typeof yearRaw === "number" ? yearRaw : Number(yearRaw);
  const number = clean(String(metadata.articleNumber ?? articleNumber));

  return {
    title,
    url: number ? ieeeDocumentUrl(number) : "",
    ...(doi ? { doi } : {}),
    authors,
    ...(venue ? { venue } : {}),
    ...(Number.isFinite(year) && yearRaw !== undefined && yearRaw !== "" ? { year } : {}),
    abstract,
    providers: ["ieee"],
  };
}

export async function fetchIeeeDetail(
  articleNumber: string,
  opts: { signal?: AbortSignal } = {},
): Promise<Paper> {
  const url = ieeeDocumentUrl(articleNumber);
  const timeoutSignal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS.ieee);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(url, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      Origin: "https://ieeexplore.ieee.org",
      Referer: url,
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    },
    signal,
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`IEEE ${res.status}`);
  return ieeeMetadataToPaper(extractIeeeMetadata(await res.text()), articleNumber);
}
