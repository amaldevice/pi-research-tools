import type { SearchResponse } from "./types.js";
import { arxivSearch } from "./providers/arxiv.js";
import { semanticScholarSearch } from "./providers/semantic-scholar.js";
import { openalexSearch } from "./providers/openalex.js";
import { garudaSearch } from "./providers/garuda.js";
import { ieeeSearch } from "./providers/ieee.js";

export const ACADEMIC_PROVIDERS = ["arxiv", "semantic-scholar", "openalex", "garuda", "ieee"] as const;
export type AcademicProvider = (typeof ACADEMIC_PROVIDERS)[number];

export async function runProvider(name: AcademicProvider, query: string, numResults?: number): Promise<SearchResponse> {
  switch (name) {
    case "arxiv": return arxivSearch(query, { numResults });
    case "semantic-scholar": return semanticScholarSearch(query, { numResults });
    case "openalex": return openalexSearch(query, { numResults });
    case "garuda": return garudaSearch(query, { numResults });
    case "ieee": return ieeeSearch(query, { numResults });
  }
}

/**
 * Merge provider responses: dedup by URL, keep insertion order, cap at limit.
 * Answers from providers that synthesize one are joined with source tags.
 */
export function mergeResults(responses: SearchResponse[], limit: number): { results: SearchResponse["results"]; answer?: string; sources: string[] } {
  const seen = new Set<string>();
  const results = responses
    .flatMap((r) => r.results)
    .filter((r) => !seen.has(r.url) && seen.add(r.url))
    .slice(0, limit);
  const answers = responses.filter((r) => r.answer).map((r) => `[${r.provider}] ${r.answer}`);
  return { results, answer: answers.length > 0 ? answers.join("\n\n") : undefined, sources: responses.map((r) => r.provider) };
}

// ponytail: fires all 5 providers every search; original used waves to stop at 3
// successes. Fine at this scale — add wave batching if rate limits bite.
export async function academicSearch(query: string, numResults = 5): Promise<SearchResponse> {
  const settled = await Promise.allSettled(ACADEMIC_PROVIDERS.map((p) => runProvider(p, query, numResults)));

  const ok: SearchResponse[] = [];
  const errors: string[] = [];
  settled.forEach((s, i) => {
    if (s.status === "fulfilled" && s.value.results.length > 0) ok.push(s.value);
    else {
      const msg = s.status === "rejected" ? String(s.reason?.message ?? s.reason) : `${s.value.provider}: empty`;
      errors.push(`${ACADEMIC_PROVIDERS[i]}: ${msg}`);
    }
  });

  if (ok.length === 0) {
    return { provider: "academic", query, results: [], error: `All failed. ${errors.join("; ")}` };
  }

  const merged = mergeResults(ok, numResults);
  return {
    provider: merged.sources.join("+"),
    query,
    results: merged.results,
    answer: merged.answer,
    ...(errors.length > 0 ? { error: `Partial: ${errors.join("; ")}` } : {}),
  };
}
