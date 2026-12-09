import { clean } from "../text.js";
import type { EngineErrorKind, WebResult } from "../types.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./exa.js";

const SNIPPET_MAX_CHARS = 600;
const ENDPOINT = "https://html.duckduckgo.com/html/";
// The browser User-Agent from the research probe (keyless-engine-contracts.md 3.1):
// the no-JS endpoint is bot-checked, and default/empty agents are likelier refused.
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
// Anomaly challenge markers seen live (research 3.2); the status could change,
// so the body is checked too, on any 2xx.
const ANOMALY_MARKERS = ["anomaly-modal", "anomaly.js", "bots use DuckDuckGo too"];

/**
 * DuckDuckGo's kind per signal (keyless-engine-contracts.md 3.2-3.3, spec #60):
 * 202 or an anomaly-marker page is `blocked` (never an empty success); a bare
 * 403 on this keyless Engine cannot mean a bad key, so it is also `blocked`;
 * 429 is `rate_limit`; 408/5xx are `transient`; anything else is `config`.
 */
function kindForStatus(status: number): EngineErrorKind {
  if (status === 403) return "blocked";
  if (status === 429) return "rate_limit";
  if (status === 408 || status >= 500) return "transient";
  return "config";
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function textOf(innerHtml: string): string {
  return clean(decodeEntities(innerHtml.replace(/<[^>]*>/g, " ")));
}

interface Anchor {
  href: string;
  classes: string[];
  inner: string;
}

function anchorsOf(html: string): Anchor[] {
  const anchors: Anchor[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of match[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? "";
    }
    anchors.push({
      href: attrs.href ?? "",
      classes: (attrs.class ?? "").split(/\s+/).filter(Boolean),
      inner: match[2],
    });
  }
  return anchors;
}

/** Result hrefs are DDG redirects (`//duckduckgo.com/l/?uddg=<encoded>&rut=…`); unwrap `uddg`. */
function resultUrl(href: string): string | undefined {
  const decoded = decodeEntities(href.trim());
  if (!decoded) return undefined;
  try {
    const parsed = new URL(decoded, "https://html.duckduckgo.com");
    const target = parsed.searchParams.get("uddg");
    if (target) return target;
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** Dedup key: scheme/host lowercased, fragment and trailing slash dropped, default ports dropped. */
function canonicalKey(url: string): string {
  try {
    const parsed = new URL(url);
    const port =
      parsed.port &&
      !(
        (parsed.protocol === "https:" && parsed.port === "443") ||
        (parsed.protocol === "http:" && parsed.port === "80")
      )
        ? `:${parsed.port}`
        : "";
    const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/$/, "") : parsed.pathname;
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${port}${path}${parsed.search}`;
  } catch {
    return url;
  }
}

function parseResults(html: string, numResults: number): WebResult[] {
  const anchors = anchorsOf(html);
  const seen = new Set<string>();
  const results: WebResult[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    if (!anchor.classes.includes("result__a")) continue;
    // The snippet is the next result__snippet anchor before the next result.
    let snippet = "";
    for (let j = i + 1; j < anchors.length; j++) {
      if (anchors[j].classes.includes("result__a")) break;
      if (anchors[j].classes.includes("result__snippet")) {
        snippet = textOf(anchors[j].inner).slice(0, SNIPPET_MAX_CHARS);
        break;
      }
    }
    const url = resultUrl(anchor.href);
    if (!url) continue;
    let protocol: string;
    try {
      protocol = new URL(url).protocol;
    } catch {
      continue;
    }
    if (protocol !== "http:" && protocol !== "https:") continue;
    const key = canonicalKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const title = textOf(anchor.inner);
    // DDG's results markup carries no reliable date, so publishedDate is omitted;
    // undated results are kept under recency by the client-side filter (partial).
    results.push({ title: title || url, url, snippet, engine: "duckduckgo" });
    if (results.length >= numResults) break;
  }
  return results;
}

async function duckduckgoSearch(request: EngineSearchRequest): Promise<WebResult[]> {
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": USER_AGENT,
        Accept: "text/html",
      },
      body: new URLSearchParams({ q: request.query }).toString(),
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "duckduckgo",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  const body = await response.text();

  if (response.status === 202) {
    throw new EngineFailure(
      "duckduckgo",
      "blocked",
      "DuckDuckGo HTTP 202 challenge page (anomaly)",
      parseRetryAfterMs(response),
    );
  }
  if (response.ok && ANOMALY_MARKERS.some((marker) => body.includes(marker))) {
    throw new EngineFailure("duckduckgo", "blocked", "DuckDuckGo anomaly challenge page");
  }
  if (!response.ok) {
    throw new EngineFailure(
      "duckduckgo",
      kindForStatus(response.status),
      `DuckDuckGo HTTP ${response.status}`,
      parseRetryAfterMs(response),
    );
  }

  return parseResults(body, request.numResults);
}

export const duckduckgoEngine: WebEngine = {
  name: "duckduckgo",
  // Keyless: no envVar. Declares no native filters (research: unverified), so
  // #67 re-applies domain/recency client-side and records client/partial.
  filters: { domains: "none", recency: "none" },
  search: duckduckgoSearch,
};
