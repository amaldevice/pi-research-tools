import type { Paper } from "../types.js";
import { bareDoi, clean } from "../text.js";
import { PROVIDER_TIMEOUT_MS } from "./timeouts.js";

// arXiv API — free, keyless, XML Atom feed
// Docs: https://info.arxiv.org/help/api/user-manual.html
// Terms of Use allow one request every three seconds on a single connection.
export const ARXIV_API = "http://export.arxiv.org/api/query";
const MIN_INTERVAL_MS = 3000;

/** Reserved time of the most recent request, including queued ones. */
let lastRequestAt: number | undefined;

/** Test-only: forget the throttle's state so offline tests stay fast. */
export function resetArxivThrottle(): void {
  lastRequestAt = undefined;
}

/**
 * Reserve the next slot synchronously, then wait for it. Concurrent callers queue
 * behind one another instead of all observing the same stale timestamp.
 * The reservation is kept even when the waiter is cancelled: the slot simply
 * goes unused, so remaining callers keep their order and spacing and the
 * shared throttle is never reset or corrupted.
 * The wait observes the caller's abort signal so a caller cancelled while
 * queued rejects instead of issuing its request when the slot arrives.
 */
async function waitForSlot(signal?: AbortSignal | null): Promise<void> {
  // An already-abandoned caller must not consume a slot and delay the next
  // real request. This check is synchronous with the reservation below, so no
  // abort can slip between them.
  signal?.throwIfAborted();
  const now = Date.now();
  const wait = lastRequestAt === undefined ? 0 : Math.max(0, lastRequestAt + MIN_INTERVAL_MS - now);
  lastRequestAt = now + wait;
  if (wait <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(onSlot, wait);
    function onSlot(): void {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    function onAbort(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason ?? new DOMException("aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The only way to reach the arXiv query API. Search and detail both go through
 * here, so neither can bypass the three-second slot.
 */
export async function arxivFetch(url: string, init: RequestInit): Promise<Response> {
  await waitForSlot(init.signal as AbortSignal | null | undefined);
  // A caller aborted while queued — or in the gap between slot and fetch —
  // must never issue its request.
  init.signal?.throwIfAborted();
  return fetch(url, init);
}

export async function arxivSearch(
  query: string,
  opts: { numResults?: number; signal?: AbortSignal }
): Promise<Paper[]> {
  const url = new URL(ARXIV_API);
  url.searchParams.set("search_query", `all:${query}`);
  url.searchParams.set("start", "0");
  url.searchParams.set("max_results", String(opts.numResults ?? 5));
  url.searchParams.set("sortBy", "relevance");

  const timeoutSignal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS.arxiv);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  const res = await arxivFetch(url.toString(), {
    headers: { Accept: "application/atom+xml" },
    signal,
  });
  if (!res.ok) throw new Error(`arXiv ${res.status}`);

  return parseArxivXml(await res.text(), opts.numResults ?? 5);
}

/** Map an arXiv Atom feed to clean Paper records. No rendering here. */
export function parseArxivXml(xml: string, limit = 5): Paper[] {
  const papers: Paper[] = [];
  const entries = xml.split("<entry>").slice(1);

  for (const entry of entries.slice(0, limit)) {
    const title = clean(extractTag(entry, "title") ?? "");
    const id = clean(extractTag(entry, "id") ?? "");
    if (!title || !id) continue;

    const arxivId = bareArxivId(id);
    const doi = bareDoi(extractTag(entry, "arxiv:doi"));
    const abstract = clean(extractTag(entry, "summary") ?? "") || undefined;
    const published = extractTag(entry, "published");
    const year = published ? Number(published.slice(0, 4)) : undefined;
    const authors = (entry.split("<author>").slice(1)
      .map((block) => clean(block.match(/<name[^>]*>([^<]+)<\/name>/)?.[1] ?? ""))
      .filter(Boolean));
    const pdfUrl = entry.match(/<link[^>]+title="pdf"[^>]+href="([^"]+)"/)?.[1]
      ?? entry.match(/<link[^>]+href="([^"]+)"[^>]+title="pdf"/)?.[1];

    papers.push({
      title,
      url: id,
      ...(doi ? { doi } : {}),
      ...(arxivId ? { arxivId } : {}),
      authors,
      ...(abstract ? { abstract } : {}),
      ...(Number.isFinite(year) ? { year: year as number } : {}),
      ...(pdfUrl ? { pdfUrl } : {}),
      providers: ["arxiv"],
    });
  }

  return papers;
}

function bareArxivId(id: string): string | undefined {
  const last = id.split("/").pop()?.replace(/v\d+$/, "");
  return last || undefined;
}

function extractTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1].trim() : undefined;
}
