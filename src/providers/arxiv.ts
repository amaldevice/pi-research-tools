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
/** Tail of the serialized slot queue; each waiter releases the next in turn. */
let queueTail: Promise<void> = Promise.resolve();

/** Test-only: forget the throttle's state so offline tests stay fast. */
export function resetArxivThrottle(): void {
  lastRequestAt = undefined;
  queueTail = Promise.resolve();
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("aborted", "AbortError");
}

/** Wait for the previous queue entry, but let this caller abandon immediately. */
function waitForTurn(turn: Promise<void>, signal?: AbortSignal | null): Promise<void> {
  if (!signal) return turn;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortReason(signal));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    turn.then(
      () => {
        cleanup();
        resolve();
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );
  });
}

function delay(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortReason(signal!));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Serialize callers through a queue. Cancelling a waiter removes its turn
 * instead of leaving a reserved hole, so later callers move up without ever
 * reducing the three-second spacing between actual requests.
 */
async function waitForSlot(signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();

  let release!: () => void;
  const turn = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = queueTail;
  queueTail = turn;

  try {
    await waitForTurn(previous, signal);
    signal?.throwIfAborted();

    const now = Date.now();
    const wait = lastRequestAt === undefined ? 0 : Math.max(0, lastRequestAt + MIN_INTERVAL_MS - now);
    if (wait > 0) await delay(wait, signal);
    signal?.throwIfAborted();

    lastRequestAt = Date.now();
  } finally {
    release();
  }
}

/**
 * The only way to reach the arXiv query API. Search and detail both go through
 * here, so neither can bypass the three-second slot.
 */
export async function arxivFetch(url: string, init: RequestInit): Promise<Response> {
  await waitForSlot(init.signal);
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
  // Keep legacy archive categories: /abs/cs/0701001v2 -> cs/0701001.
  const path = id.match(/\/(?:abs|pdf|html)\/(.+)$/i)?.[1] ?? id;
  const bare = path.split("?")[0].replace(/\.pdf$/i, "").replace(/v\d+$/i, "");
  return bare || undefined;
}

function extractTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1].trim() : undefined;
}
