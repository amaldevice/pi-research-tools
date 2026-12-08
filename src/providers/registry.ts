import type { Paper } from "../types.js";
import { arxivSearch } from "./arxiv.js";
import { crossrefSearch } from "./crossref.js";
import { garudaSearch } from "./garuda.js";
import { ieeeSearch } from "./ieee.js";
import { openalexSearch } from "./openalex.js";
import { semanticScholarSearch } from "./semantic-scholar.js";

/**
 * One entry per fan-out provider: budget, merge priority, and call site.
 * Adding a provider means editing this file and the provider module only.
 */
/** Per-attempt cancellation, threaded from the fan-out budget to the fetch. */
export interface ProviderSearchOptions {
  signal?: AbortSignal;
}

export interface ProviderDefinition {
  name: AcademicProvider;
  timeoutMs: number;
  priority: number;
  search: (query: string, numResults?: number, opts?: ProviderSearchOptions) => Promise<Paper[]>;
}

export type AcademicProvider =
  | "arxiv"
  | "semantic-scholar"
  | "openalex"
  | "garuda"
  | "ieee"
  | "crossref";

/** Ordered by merge priority (ADR 0002); see FANOUT_PROVIDERS for call order. */
export const PROVIDERS: readonly ProviderDefinition[] = [
  {
    name: "crossref",
    priority: 0,
    timeoutMs: 6000,
    search: (q, n, opts) => crossrefSearch(q, { numResults: n, signal: opts?.signal }),
  },
  {
    name: "openalex",
    priority: 1,
    timeoutMs: 6000,
    search: (q, n, opts) => openalexSearch(q, { numResults: n, signal: opts?.signal }),
  },
  {
    name: "semantic-scholar",
    priority: 2,
    timeoutMs: 6000,
    search: (q, n, opts) => semanticScholarSearch(q, { numResults: n, signal: opts?.signal }),
  },
  {
    name: "arxiv",
    priority: 3,
    timeoutMs: 6000,
    search: (q, n, opts) => arxivSearch(q, { numResults: n, signal: opts?.signal }),
  },
  {
    name: "ieee",
    priority: 4,
    timeoutMs: 2500,
    search: (q, n, opts) => ieeeSearch(q, { numResults: n, signal: opts?.signal }),
  },
  {
    name: "garuda",
    priority: 5,
    timeoutMs: 2500,
    search: (q, n, opts) => garudaSearch(q, { numResults: n, signal: opts?.signal }),
  },
];

const BY_NAME = new Map<string, ProviderDefinition>(PROVIDERS.map((entry) => [entry.name, entry]));

/** Tool parameter order, kept stable for downstream scripts. */
export const ACADEMIC_PROVIDERS = [
  "arxiv",
  "semantic-scholar",
  "openalex",
  "garuda",
  "ieee",
  "crossref",
] as const;

/** Fan-out order; also the order of providers/errors in a search payload. */
export const FANOUT_PROVIDERS = [
  "crossref",
  "openalex",
  "semantic-scholar",
  "arxiv",
  "garuda",
  "ieee",
] as const;

/** Stable output order for the manual smoke check. */
export const SMOKE_PROVIDERS = [
  "arxiv",
  "semantic-scholar",
  "openalex",
  "crossref",
  "garuda",
  "ieee",
] as const;

export const PROVIDER_PRIORITY: Record<string, number> = Object.fromEntries(
  PROVIDERS.map((entry) => [entry.name, entry.priority]),
);

export const PROVIDER_TIMEOUT_MS = Object.fromEntries(
  PROVIDERS.map((entry) => [entry.name, entry.timeoutMs]),
) as Record<AcademicProvider, number>;

export function callProvider(
  name: AcademicProvider,
  query: string,
  numResults?: number,
  opts?: ProviderSearchOptions,
): Promise<Paper[]> {
  const provider = BY_NAME.get(name);
  if (!provider) throw new Error(`${name} is not wired into the fan-out yet`);
  return provider.search(query, numResults, opts);
}
