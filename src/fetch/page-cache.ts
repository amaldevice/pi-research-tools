/**
 * In-memory page cache shared by `deep_research` and `fetch_page` (spec #107, ticket #114).
 *
 * Only pages that contributed a returned Passage are stored (by `deep_research`,
 * after all selection and caps), with their full extracted text and title.
 * `fetch_page` reads through the cache on its HTTP strategy only; it never
 * populates the cache, and the browser strategy bypasses it entirely.
 * Errors and failed fetches are never cached.
 *
 * Limits: LRU with 2,000,000 total characters, 500,000 characters per page
 * (a page over the per-page limit is simply not cached), and a 10-minute
 * lifetime. Expired entries are purged on access and on insert; there is
 * no timer.
 *
 * Keying: entries are keyed by the final URL (post-redirect `finalUrl` from
 * `readFullTextPage`). Because `fetch_page` only knows the requested URL
 * before fetching, the requested URL is stored as an alias key pointing at
 * the same entry when it differs from the final URL. The entry's size is
 * counted once. Recency is updated on `get`. Keys are canonicalized with
 * `canonicalUrlKey` (F13), so scheme/host/port/trailing-slash variants hit.
 *
 * The cache is a per-process module singleton by default: resident hosts
 * (pi in-process, the MCP server) benefit across calls, while one-shot CLI
 * processes simply do not reuse entries across invocations.
 */

import { canonicalUrlKey } from "../engines/shared.js";
import type { FullTextPage } from "./page-read.js";

/** A cached full-text page: exactly what `readFullTextPage` returns (F12). */
export type CachedPage = FullTextPage;

export interface PageCacheOptions {
  /** Clock seam for tests; defaults to `Date.now`. */
  now?: () => number;
}

export const PAGE_CACHE_MAX_TOTAL_CHARS = 2_000_000;
export const PAGE_CACHE_MAX_PAGE_CHARS = 500_000;
export const PAGE_CACHE_LIFETIME_MS = 10 * 60_000;

interface StoredEntry {
  page: CachedPage;
  expiresAt: number;
  keys: Set<string>;
}

export class PageCache {
  readonly #now: () => number;
  /** Key -> entry, in LRU order (least-recently-used first). Aliases share one entry. */
  readonly #byKey = new Map<string, StoredEntry>();
  #totalChars = 0;

  constructor(options: PageCacheOptions = {}) {
    this.#now = options.now ?? Date.now;
  }

  #remove(entry: StoredEntry): void {
    for (const key of entry.keys) {
      if (this.#byKey.get(key) === entry) this.#byKey.delete(key);
    }
    this.#totalChars -= entry.page.text.length;
  }

  #purgeExpired(): void {
    const now = this.#now();
    for (const entry of new Set(this.#byKey.values())) {
      if (now >= entry.expiresAt) this.#remove(entry);
    }
  }

  /** Look up a page by requested or final URL; refreshes recency on a hit. Keys are canonicalized (F13). */
  get(url: string): CachedPage | undefined {
    const entry = this.#byKey.get(canonicalUrlKey(url));
    if (!entry) return undefined;
    if (this.#now() >= entry.expiresAt) {
      this.#remove(entry);
      return undefined;
    }
    // Move every alias key to the most-recently-used end.
    for (const key of entry.keys) {
      this.#byKey.delete(key);
      this.#byKey.set(key, entry);
    }
    return entry.page;
  }

  /**
   * Store `page` under its final URL, plus `requestedUrl` as an alias when
   * it differs. Pages over the per-page limit are not cached. Re-putting a
   * URL replaces the previous entry and frees its size.
   */
  put(requestedUrl: string, page: CachedPage): void {
    if (page.text.length > PAGE_CACHE_MAX_PAGE_CHARS) return;
    this.#purgeExpired();
    const keys = new Set([canonicalUrlKey(page.finalUrl), canonicalUrlKey(requestedUrl)]);
    for (const key of keys) {
      const existing = this.#byKey.get(key);
      if (existing) this.#remove(existing);
    }
    const entry: StoredEntry = {
      page: { ...page },
      expiresAt: this.#now() + PAGE_CACHE_LIFETIME_MS,
      keys,
    };
    for (const key of keys) this.#byKey.set(key, entry);
    this.#totalChars += page.text.length;
    while (this.#totalChars > PAGE_CACHE_MAX_TOTAL_CHARS) {
      const oldest = this.#byKey.values().next().value;
      if (!oldest) break;
      this.#remove(oldest);
    }
  }

  clear(): void {
    this.#byKey.clear();
    this.#totalChars = 0;
  }
}

export function createPageCache(options: PageCacheOptions = {}): PageCache {
  return new PageCache(options);
}

/** The shared per-process cache used when a tool factory gets no cache dep. */
export const sharedPageCache = new PageCache();
