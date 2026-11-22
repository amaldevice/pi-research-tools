import type { AcademicSearchPayload, Paper, ProviderError } from "./types.js";
import { arxivSearch } from "./providers/arxiv.js";
import { crossrefSearch } from "./providers/crossref.js";

/** Every name the tool's `provider` parameter accepts. Stable for downstream tickets. */
export const ACADEMIC_PROVIDERS = [
  "arxiv", "semantic-scholar", "openalex", "garuda", "ieee", "crossref",
] as const;
export type AcademicProvider = (typeof ACADEMIC_PROVIDERS)[number];

/** Providers wired into the fan-out so far; #16/#17 add the rest. */
export const FANOUT_PROVIDERS = ["crossref", "arxiv"] as const;

export interface ProviderPapers {
  provider: string;
  papers: Paper[];
}

export interface MergePapersOptions {
  /** Cap the number of merged papers. */
  limit?: number;
  /** Cut abstracts at 400 chars and mark them. Defaults to true; pass false for detail. */
  truncateAbstract?: boolean;
}

const PROVIDER_PRIORITY: Record<string, number> = {
  crossref: 0,
  openalex: 1,
  "semantic-scholar": 2,
  arxiv: 3,
  ieee: 4,
  garuda: 5,
};

function rank(provider: string): number {
  return PROVIDER_PRIORITY[provider] ?? 99;
}

export async function runProvider(
  name: AcademicProvider,
  query: string,
  numResults?: number
): Promise<Paper[]> {
  switch (name) {
    case "arxiv": return arxivSearch(query, { numResults });
    case "crossref": return crossrefSearch(query, { numResults });
    default: throw new Error(`${name} is not wired into the fan-out yet`);
  }
}

/**
 * Dedup by DOI, then arXiv id, then normalized title. The highest-priority provider
 * supplies guidance fields; empty fields are filled from later contributors, every
 * contributor is recorded, and the longest abstract wins.
 */
export function mergePapers(groups: ProviderPapers[], opts: MergePapersOptions = {}): Paper[] {
  const ordered = [...groups].sort((a, b) => rank(a.provider) - rank(b.provider));
  const merged: Paper[] = [];
  const keyIndex = new Map<string, number>();

  for (const group of ordered) {
    for (const paper of group.papers) {
      const keys = paperKeys(paper);
      const existing = keys.map((key) => keyIndex.get(key)).find((i): i is number => i !== undefined);

      if (existing === undefined) {
        const index = merged.length;
        merged.push({ ...paper, providers: uniqueProviders([group.provider, ...paper.providers]) });
        for (const key of keys) keyIndex.set(key, index);
      } else {
        merged[existing] = fillFrom(merged[existing], paper, group.provider);
        for (const key of keys) {
          if (!keyIndex.has(key)) keyIndex.set(key, existing);
        }
      }
    }
  }

  const truncate = opts.truncateAbstract !== false;
  const result = merged.map((paper) => {
    const out: Paper = { ...paper, providers: uniqueProviders(paper.providers) };
    if (truncate && out.abstract && out.abstract.length > 400) {
      out.abstract = out.abstract.slice(0, 400);
      out.abstractTruncated = true;
    } else {
      delete out.abstractTruncated;
    }
    return out;
  });

  return opts.limit === undefined ? result : result.slice(0, opts.limit);
}

export async function academicSearch(
  query: string,
  numResults = 5,
  provider?: AcademicProvider
): Promise<AcademicSearchPayload> {
  const names: string[] = provider && provider !== "auto" ? [provider] : [...FANOUT_PROVIDERS];
  const settled = await Promise.allSettled(
    names.map((name) => runProvider(name as AcademicProvider, query, numResults))
  );

  const groups: ProviderPapers[] = [];
  const providers: string[] = [];
  const errors: ProviderError[] = [];

  settled.forEach((outcome, i) => {
    const name = names[i];
    if (outcome.status === "rejected") {
      errors.push({ provider: name, message: String(outcome.reason?.message ?? outcome.reason) });
    } else if (outcome.value.length > 0) {
      groups.push({ provider: name, papers: outcome.value });
      providers.push(name);
    }
  });

  return {
    query,
    providers,
    results: mergePapers(groups, { limit: numResults }),
    errors,
  };
}

function fillFrom(target: Paper, other: Paper, provider: string): Paper {
  const out: Paper = { ...target };
  if (!out.title && other.title) out.title = other.title;
  if (!out.url && other.url) out.url = other.url;
  if (out.authors.length === 0 && other.authors.length > 0) out.authors = [...other.authors];
  out.doi = fill(out.doi, other.doi);
  out.arxivId = fill(out.arxivId, other.arxivId);
  out.venue = fill(out.venue, other.venue);
  out.year = fill(out.year, other.year);
  out.pdfUrl = fill(out.pdfUrl, other.pdfUrl);
  out.citationCount = fill(out.citationCount, other.citationCount);
  out.score = fill(out.score, other.score);
  if (other.abstract && (!out.abstract || other.abstract.length > out.abstract.length)) {
    out.abstract = other.abstract;
  }
  out.providers = uniqueProviders([...out.providers, provider, ...other.providers]);
  return out;
}

function fill<T>(current: T | undefined, incoming: T | undefined): T | undefined {
  if (current === undefined || current === ("" as unknown as T)) return incoming;
  return current;
}

function uniqueProviders(providers: string[]): string[] {
  return [...new Set(providers)].sort((a, b) => rank(a) - rank(b));
}

function paperKeys(paper: Paper): string[] {
  const keys: string[] = [];
  if (paper.doi) keys.push(`doi:${paper.doi.trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, "")}`);
  if (paper.arxivId) keys.push(`arxiv:${paper.arxivId.toLowerCase().replace(/v\d+$/, "")}`);
  if (paper.title) keys.push(`title:${paper.title.toLowerCase().replace(/[^a-z0-9]+/g, "")}`);
  return keys;
}
