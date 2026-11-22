/** Per-provider request budgets, shared by the providers and the fan-out wrapper. */
export const PROVIDER_TIMEOUT_MS = {
  arxiv: 6000,
  "semantic-scholar": 6000,
  openalex: 6000,
  crossref: 6000,
  garuda: 2500,
  ieee: 2500,
} as const;
