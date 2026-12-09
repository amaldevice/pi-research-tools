import type { Paper } from "../types.js";
import { ieeeDocumentUrl, ieeeRecordToPaper } from "./ieee.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// IEEE Xplore article page — best-effort, like the REST search in ieee.ts.
// The abstract lives in an undocumented embedded blob:
//   xplGlobal.document.metadata = {...};
// Terms of use for the page fetch were not verified; keep it to paper_detail only.

/**
 * Extract the balanced JSON object assigned to `xplGlobal.document.metadata`.
 * String-aware brace counting (quotes and backslash escapes) so braces or
 * quotes inside string values cannot truncate the object early.
 */
function extractIeeeMetadata(html: string): Record<string, unknown> {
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

/**
 * Map one metadata blob onto a Paper via the shared IEEE record mapper.
 * A usable title is required; a missing abstract is tolerated (DOI enrichment
 * may fill it later).
 */
function ieeeMetadataToPaper(metadata: Record<string, unknown>, articleNumber: string): Paper {
  const paper = ieeeRecordToPaper(metadata, ieeeDocumentUrl(articleNumber));
  if (!paper) throw new Error("IEEE page metadata has no article title");
  return paper;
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
