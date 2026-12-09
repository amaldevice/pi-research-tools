import type { RecencyFilter, WebResult } from "../types.js";

/**
 * Filter degradation (#67, spec #60): domain filters are sent natively where
 * an Engine supports them and are ALWAYS re-applied here, so an off-domain
 * result never slips through an Engine that mis-filters. Recency likewise
 * drops results whose known date is outside the window; undated results
 * are kept.
 */
export interface NormalizedFilters {
  domains: string[];
  excludeDomains: string[];
  recency?: RecencyFilter;
}

const RECENCY_DAYS: Record<RecencyFilter, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

/** Normalize one domain value: scheme, `www.`, path/query/fragment and port removed, lowercased. */
export function normalizeDomain(value: string): string {
  let host = value.trim().toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^\/\//, "");
  host = host.split(/[/?#]/)[0] ?? "";
  const at = host.lastIndexOf("@");
  if (at >= 0) host = host.slice(at + 1);
  host = host.split(":")[0] ?? "";
  host = host
    .replace(/^\*\./, "")
    .replace(/^www\./, "")
    .replace(/\.$/, "")
    .trim();
  return /^[a-z0-9.-]+$/.test(host) && !host.startsWith(".") && !host.includes("..") ? host : "";
}

export function normalizeDomains(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const value of values ?? []) {
    const domain = normalizeDomain(value);
    if (domain) seen.add(domain);
  }
  return [...seen];
}

/** Lowercased host of a result URL, or "" when it cannot be determined. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return normalizeDomain(url).replace(/^www\./, "");
  }
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Absolute lower bound (YYYY-MM-DD, UTC) for a recency window as of `now`. */
export function recencyCutoff(recency: RecencyFilter, now = new Date()): string {
  const cutoff = new Date(now.getTime() - RECENCY_DAYS[recency] * 86_400_000);
  return cutoff.toISOString().slice(0, 10);
}

/** Re-apply domain and recency filters to results, whatever the Engine sent back. */
export function applyClientFilters(results: WebResult[], filters: NormalizedFilters): WebResult[] {
  const cutoff = filters.recency ? recencyCutoff(filters.recency) : undefined;
  return results.filter((result) => {
    const host = hostOf(result.url);
    if (filters.domains.length > 0) {
      if (!host || !filters.domains.some((domain) => matchesDomain(host, domain))) return false;
    }
    if (host && filters.excludeDomains.some((domain) => matchesDomain(host, domain))) return false;
    if (cutoff && result.publishedDate && result.publishedDate < cutoff) return false;
    return true;
  });
}
