import type { AcademicSearchPayload, Paper, ProviderError } from "./types.js";
import {
  ACADEMIC_PROVIDERS,
  callProvider,
  FANOUT_PROVIDERS,
  PROVIDER_PRIORITY,
  PROVIDER_TIMEOUT_MS,
  type AcademicProvider,
} from "./providers/registry.js";

export { ACADEMIC_PROVIDERS, FANOUT_PROVIDERS, PROVIDER_PRIORITY };
export type { AcademicProvider };

/** Providers attempted for a call; 'auto' means the whole fan-out. */
export function attemptedProviders(provider?: AcademicProvider | "auto"): AcademicProvider[] {
  return provider && provider !== "auto" ? [provider] : [...FANOUT_PROVIDERS];
}

/**
 * `isError` is reserved for results that would mislead: no provider returned a
 * paper, or (auto fan-out only) fewer than three providers succeeded with fewer
 * than three papers between them. An empty 200 counts as a failure, so
 * `providers` is the success measure.
 *
 * Pass the requested provider so grading knows the mode explicitly: an
 * explicitly selected provider returning at least one paper is always success,
 * and an empty selected provider is a total failure. Auto fan-out (or an
 * omitted provider) keeps the degraded thresholds. Never infer single mode
 * from the successful-provider count.
 */
export function gradeFanout(
  payload: AcademicSearchPayload,
  requestedProvider?: AcademicProvider | "auto",
): { isError: boolean; totalFailure: boolean } {
  const succeeded = payload.providers.length;
  const totalFailure = succeeded === 0;
  if (requestedProvider !== undefined && requestedProvider !== "auto") {
    return { isError: totalFailure, totalFailure };
  }
  return {
    isError: totalFailure || (succeeded < 3 && payload.results.length < 3),
    totalFailure,
  };
}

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

function rank(provider: string): number {
  return PROVIDER_PRIORITY[provider] ?? 99;
}

/** Caller-facing outcome plus the underlying provider promise's settlement. */
interface BudgetedAttempt<T> {
  result: Promise<T>;
  runSettled: Promise<void>;
}

/**
 * Bound a provider attempt to its tiered budget. Each attempt gets its own
 * AbortController: when the deadline expires the controller aborts so the
 * active fetch stops instead of running invisibly past the timeout, and the
 * attempt settles exactly once with a timeout error. A caller abort is linked
 * the same way, so work stops when the caller goes away. The timer and the
 * caller listener are cleared whenever the attempt settles first.
 *
 * `result` is the caller-facing outcome. `runSettled` tracks the underlying
 * provider promise separately: retry logic uses it to avoid starting a new
 * attempt while an aborted transport is still winding down.
 */
function withBudget<T>(
  name: AcademicProvider,
  run: (signal: AbortSignal) => Promise<T>,
  callerSignal?: AbortSignal,
): BudgetedAttempt<T> {
  const ms = PROVIDER_TIMEOUT_MS[name];
  const controller = new AbortController();
  let markRunSettled!: () => void;
  const runSettled = new Promise<void>((resolve) => {
    markRunSettled = resolve;
  });

  const result = new Promise<T>((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(onDeadline, ms);
    function onDeadline(): void {
      if (finished) return;
      finished = true;
      callerSignal?.removeEventListener("abort", onCallerAbort);
      const error = new Error(`timeout after ${ms}ms`);
      controller.abort(error);
      reject(error);
    }
    function onCallerAbort(): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      controller.abort(callerSignal?.reason);
      reject(callerSignal?.reason ?? new Error("aborted"));
    }
    function settle(done: () => void): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
      done();
    }
    if (callerSignal?.aborted) {
      onCallerAbort();
      markRunSettled();
      return;
    }
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

    let running: Promise<T>;
    try {
      running = run(controller.signal);
    } catch (error) {
      markRunSettled();
      settle(() => reject(error));
      return;
    }
    running.then(
      (value) => {
        markRunSettled();
        settle(() => resolve(value));
      },
      (error) => {
        markRunSettled();
        settle(() => reject(error));
      },
    );
  });

  return { result, runSettled };
}

/** Only providers with a polite-pool contract get a second attempt. */
const RETRYABLE_PROVIDERS: ReadonlySet<string> = new Set(["crossref", "openalex"]);
const RETRY_BACKOFF_MS = 1000;

export async function runProvider(
  name: AcademicProvider,
  query: string,
  numResults?: number,
  opts?: { signal?: AbortSignal },
): Promise<Paper[]> {
  const attempt = () =>
    withBudget(name, (signal) => callProvider(name, query, numResults, { signal }), opts?.signal);
  const first = attempt();
  let firstRunSettled = false;
  void first.runSettled.then(() => {
    firstRunSettled = true;
  });

  try {
    return await first.result;
  } catch (error) {
    if (!RETRYABLE_PROVIDERS.has(name)) throw error;
    opts?.signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        opts?.signal?.removeEventListener("abort", onAbort);
        resolve();
      }, RETRY_BACKOFF_MS);
      const onAbort = () => {
        clearTimeout(timer);
        reject(opts?.signal?.reason ?? error);
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });
    });
    // A timed-out transport may ignore abort and keep running. Never overlap it
    // with a retry: if it has not settled by the end of backoff, give up on the
    // retry and surface the original failure.
    if (!firstRunSettled) throw error;
    return attempt().result;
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
      // Citation counts are OpenAlex-only: never let another provider introduce one.
      const incoming: Paper = group.provider === "openalex" ? paper : withoutCitationCount(paper);
      const keys = paperKeys(incoming);
      const existing = keys
        .map((key) => keyIndex.get(key))
        .find((i): i is number => i !== undefined);

      if (existing === undefined) {
        const index = merged.length;
        merged.push({
          ...incoming,
          providers: uniqueProviders([group.provider, ...incoming.providers]),
        });
        for (const key of keys) keyIndex.set(key, index);
      } else {
        merged[existing] = fillFrom(merged[existing], incoming, group.provider);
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
  provider?: AcademicProvider | "auto",
  opts?: { signal?: AbortSignal },
): Promise<AcademicSearchPayload> {
  const names = attemptedProviders(provider);
  const settled = await Promise.allSettled(
    names.map((name) => runProvider(name, query, numResults, opts)),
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
    } else {
      errors.push({ provider: name, message: "no papers returned" });
    }
  });

  const payload: AcademicSearchPayload = {
    query,
    providers,
    results: mergePapers(groups, { limit: numResults }),
    errors,
  };
  if (gradeFanout(payload, provider).totalFailure) {
    throw new Error(
      `academic_search: all ${names.length} providers failed (${errors
        .map((error) => `${error.provider}: ${error.message}`)
        .join("; ")})`,
    );
  }
  return payload;
}

function fillFrom(target: Paper, other: Paper, provider: string): Paper {
  const out: Paper = { ...target };
  if (!out.title && other.title) out.title = other.title;
  if (!out.url && other.url) out.url = other.url;
  if (out.authors.length === 0 && other.authors.length > 0) out.authors = [...other.authors];
  out.doi = fill(out.doi, other.doi);
  // arXiv is authoritative for arxivId, ahead of Semantic Scholar regardless of
  // the general provider priority (S2 ranks above arXiv for all other fields).
  out.arxivId =
    provider === "arxiv" && other.arxivId ? other.arxivId : fill(out.arxivId, other.arxivId);
  out.venue = fill(out.venue, other.venue);
  out.year = fill(out.year, other.year);
  out.pdfUrl = fill(out.pdfUrl, other.pdfUrl);
  if (provider === "openalex") out.citationCount = fill(out.citationCount, other.citationCount);
  out.score = fill(out.score, other.score);
  if (other.abstract && (!out.abstract || other.abstract.length > out.abstract.length)) {
    out.abstract = other.abstract;
  }
  out.providers = uniqueProviders([...out.providers, provider, ...other.providers]);
  return out;
}

function withoutCitationCount(paper: Paper): Paper {
  const out: Paper = { ...paper };
  delete out.citationCount;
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
  if (paper.doi)
    keys.push(
      `doi:${paper.doi
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\/(dx\.)?doi\.org\//, "")}`,
    );
  if (paper.arxivId) keys.push(`arxiv:${paper.arxivId.toLowerCase().replace(/v\d+$/, "")}`);
  if (paper.title) keys.push(`title:${paper.title.toLowerCase().replace(/[^a-z0-9]+/g, "")}`);
  return keys;
}
