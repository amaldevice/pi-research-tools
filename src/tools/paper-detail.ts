import { Type } from "typebox";
import { fail, messageOf } from "../errors.js";
import { detectIdentifier, normalizeDoi, type Identifier } from "../identifiers.js";
import { mergePapers, type ProviderPapers } from "../search.js";
import { Paper, ProviderError } from "../types.js";
import { parseCrossrefResponse } from "../providers/crossref.js";
import { parseOpenAlexResponse } from "../providers/openalex.js";
import { parseSemanticScholarResponse } from "../providers/semantic-scholar.js";
import { ARXIV_API, arxivFetch, parseArxivXml } from "../providers/arxiv.js";
import {
  fetchGarudaDetail,
  garudaDetailUrl,
  type GarudaDetail,
} from "../providers/garuda-detail.js";
import { fetchIeeeDetail } from "../providers/ieee-detail.js";
import { renderPapers } from "../render.js";

const S2_FIELDS = "title,abstract,url,year,venue,authors,externalIds,openAccessPdf";
const JSON_HEADERS = { Accept: "application/json" };
const TIMEOUT = 6000;

type Lookup = { provider: string; load: () => Promise<Paper[]> };

async function json(url: string, headers: Record<string, string> = JSON_HEADERS): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Crossref single-work responses wrap the record in `message`, not `message.items`. */
async function crossrefByDoi(doi: string): Promise<Paper[]> {
  const data = await json(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
  return parseCrossrefResponse({ message: { items: [(data as any)?.message] } });
}

/** OpenAlex single-entity responses are a bare work, not `results[]`. */
async function openalexByDoi(doi: string): Promise<Paper[]> {
  const data = await json(`https://api.openalex.org/works/https://doi.org/${doi}`);
  return parseOpenAlexResponse({ results: [data] });
}

/** S2 single-entity responses are a bare paper, not `data[]`. */
async function semanticScholarBy(kind: "DOI" | "ARXIV", value: string): Promise<Paper[]> {
  const data = await json(
    `https://api.semanticscholar.org/graph/v1/paper/${kind}:${encodeURIComponent(value)}?fields=${S2_FIELDS}`,
  );
  return parseSemanticScholarResponse({ data: [data] });
}

async function arxivById(id: string): Promise<Paper[]> {
  const url = new URL(ARXIV_API);
  url.searchParams.set("id_list", id);
  const res = await arxivFetch(url.toString(), {
    headers: { Accept: "application/atom+xml" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`arXiv ${res.status}`);
  return parseArxivXml(await res.text());
}

function normalizeDoiForMatch(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const bare = value
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
  return bare ? bare.toLowerCase() : undefined;
}

function normalizeArxivForMatch(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const bare = value.trim().toLowerCase().replace(/v\d+$/, "");
  return bare || undefined;
}

function matchesDoi(doi: string): (paper: Paper) => boolean {
  const want = normalizeDoiForMatch(doi);
  return (paper) => normalizeDoiForMatch(paper.doi) === want;
}

function matchesArxiv(arxivId: string): (paper: Paper) => boolean {
  const want = normalizeArxivForMatch(arxivId);
  return (paper) => normalizeArxivForMatch(paper.arxivId) === want;
}

function doiLookups(doi: string): Lookup[] {
  return [
    { provider: "crossref", load: () => crossrefByDoi(doi) },
    { provider: "openalex", load: () => openalexByDoi(doi) },
    { provider: "semantic-scholar", load: () => semanticScholarBy("DOI", doi) },
  ];
}

/** Map the GARUDA detail shape into the normalized Paper record. No rendering here. */
export function garudaDetailToPaper(detail: GarudaDetail): Paper {
  const year = detail.publishDate.match(/\b(?:19|20)\d{2}\b/)?.[0];
  return {
    title: detail.title,
    url: detail.detailUrl || garudaDetailUrl(detail.garudaId),
    ...(detail.doi ? { doi: detail.doi } : {}),
    authors: detail.authors,
    ...(detail.journal ? { venue: detail.journal } : {}),
    ...(year ? { year: Number(year) } : {}),
    ...(detail.abstract ? { abstract: detail.abstract } : {}),
    ...(detail.fullPdf || detail.downloadOriginal
      ? { pdfUrl: detail.fullPdf || detail.downloadOriginal }
      : {}),
    providers: ["garuda"],
  };
}

/** Follow a generic URL to a DOI/arXiv/GARUDA identifier via redirects or page metadata. */
async function resolveUrl(url: string): Promise<Identifier> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (error) {
    return { type: "unknown", message: `Could not fetch ${url}: ${messageOf(error)}` };
  }

  const redirected = detectIdentifier(res.url || url);
  if (redirected.type !== "url" && redirected.type !== "unknown") return redirected;

  if (res.ok) {
    const html = await res.text();
    const doiTag =
      html.match(/<meta[^>]+name=["']citation_doi["'][^>]+content=["']([^"']+)["']/i) ??
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']citation_doi["']/i);
    if (doiTag) {
      const doi = normalizeDoi(doiTag[1]);
      if (doi) return { type: "doi", value: doi };
    }
    const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
    if (canonical) {
      const fromCanonical = detectIdentifier(canonical[1]);
      if (fromCanonical.type !== "url" && fromCanonical.type !== "unknown") return fromCanonical;
    }
  }

  return {
    type: "unknown",
    message: `Could not resolve ${url} to a DOI, arXiv id, GARUDA id, or IEEE article.`,
  };
}

/**
 * Resolve one identifier to a single, fully merged Paper. Field precedence lives in
 * `mergePapers`: Crossref for bibliographic fields, arXiv then S2 for arxivId,
 * OpenAlex then S2 for pdfUrl, longest abstract, OpenAlex-only citationCount.
 */
export async function resolvePaperDetail(
  id: string,
): Promise<{ paper: Paper; errors: ProviderError[] }> {
  let identifier = detectIdentifier(id);
  if (identifier.type === "unknown") throw new Error(identifier.message);
  if (identifier.type === "url") {
    identifier = await resolveUrl(identifier.value);
    if (identifier.type === "unknown") throw new Error(identifier.message);
  }

  const groups: ProviderPapers[] = [];
  const errors: ProviderError[] = [];
  const collect = async (
    lookups: Lookup[],
    matches: (paper: Paper) => boolean,
    expected: string,
  ): Promise<Paper[]> => {
    const collected: Paper[] = [];
    const settled = await Promise.allSettled(lookups.map((lookup) => lookup.load()));
    settled.forEach((outcome, i) => {
      const { provider } = lookups[i];
      if (outcome.status === "rejected") {
        errors.push({ provider, message: messageOf(outcome.reason) });
      } else if (outcome.value.length === 0) {
        errors.push({ provider, message: "no papers returned" });
      } else {
        const accepted = outcome.value.filter(matches);
        if (accepted.length === 0) {
          errors.push({ provider, message: `returned no record matching ${expected}` });
          return;
        }
        if (accepted.length < outcome.value.length) {
          errors.push({
            provider,
            message: `ignored ${outcome.value.length - accepted.length} record(s) not matching ${expected}`,
          });
        }
        groups.push({ provider, papers: accepted });
        collected.push(...accepted);
      }
    });
    return collected;
  };

  // Push an authoritative record, then enrich it by DOI (GARUDA and IEEE alike).
  const withAuthoritative = async (provider: string, paper: Paper, doi?: string): Promise<void> => {
    groups.push({ provider, papers: [paper] });
    if (doi) await collect(doiLookups(doi), matchesDoi(doi), `DOI ${doi}`);
  };

  if (identifier.type === "ieee") {
    let ieeePaper: Paper;
    try {
      ieeePaper = await fetchIeeeDetail(identifier.value);
    } catch (error) {
      throw new Error(`Could not resolve IEEE article ${identifier.value}: ${messageOf(error)}`);
    }
    // Enrich by DOI like GARUDA; the IEEE record stays authoritative.
    await withAuthoritative("ieee", ieeePaper, ieeePaper.doi);
  } else if (identifier.type === "garuda") {
    const detailUrl = identifier.value;
    let detail: GarudaDetail;
    try {
      detail = await fetchGarudaDetail(detailUrl);
    } catch (error) {
      throw new Error(`GARUDA lookup failed: ${messageOf(error)}`);
    }
    if (detail.error || !detail.title) {
      throw new Error(
        `Could not resolve GARUDA article ${identifier.value}${detail.error ? `: ${detail.error}` : ""}`,
      );
    }
    // A GARUDA article without a DOI is never resolved to one by title search.
    await withAuthoritative("garuda", garudaDetailToPaper(detail), detail.doi);
  } else if (identifier.type === "arxiv") {
    // arXiv and S2 are the only lookups that can supply a DOI here. Querying
    // Crossref/OpenAlex by the arXiv id returns an unrelated record (rows=1),
    // so resolve the DOI first and use it for the bibliographic providers.
    const arxivId = identifier.value;
    const preprintPapers = await collect(
      [
        { provider: "arxiv", load: () => arxivById(arxivId) },
        { provider: "semantic-scholar", load: () => semanticScholarBy("ARXIV", arxivId) },
      ],
      matchesArxiv(arxivId),
      `arXiv ${arxivId}`,
    );
    const doi = preprintPapers.find((paper) => paper.doi)?.doi;
    if (doi) {
      await collect(
        [
          { provider: "crossref", load: () => crossrefByDoi(doi) },
          { provider: "openalex", load: () => openalexByDoi(doi) },
        ],
        matchesDoi(doi),
        `DOI ${doi}`,
      );
    } else {
      const message = "no DOI in arXiv or Semantic Scholar response; skipped DOI-based lookup";
      errors.push({ provider: "crossref", message }, { provider: "openalex", message });
    }
  } else {
    const doi = identifier.value;
    await collect(doiLookups(doi), matchesDoi(doi), `DOI ${doi}`);
  }

  const papers = mergePapers(groups, { truncateAbstract: false });
  // Every failure message names each provider outcome, so an empty fan-out and
  // a fan-out of unrelated records stay distinguishable from hard lookup errors.
  const outcomeSummary =
    errors.length > 0
      ? errors.map((error) => `${error.provider}: ${error.message}`).join("; ")
      : "no provider details";
  if (papers.length === 0) {
    throw new Error(`No paper found for ${id} (${outcomeSummary})`);
  }
  // A provider queried by an id may return a different record; never pick that
  // one. Identifiers compare normalized (DOI case-insensitive, arXiv version
  // stripped), and a fan-out with no matching record is an explicit error.
  if (identifier.type === "arxiv") {
    const want = normalizeArxivForMatch(identifier.value);
    const paper = papers.find((candidate) => normalizeArxivForMatch(candidate.arxivId) === want);
    if (!paper) {
      throw new Error(
        `No matching record for arXiv ${identifier.value} among ${papers.length} provider paper(s) (${outcomeSummary})`,
      );
    }
    return { paper, errors };
  }
  if (identifier.type === "doi") {
    const want = normalizeDoiForMatch(identifier.value);
    const paper = papers.find((candidate) => normalizeDoiForMatch(candidate.doi) === want);
    if (!paper) {
      throw new Error(
        `No matching record for DOI ${identifier.value} among ${papers.length} provider paper(s) (${outcomeSummary})`,
      );
    }
    return { paper, errors };
  }
  if (identifier.type === "garuda") {
    // GARUDA detail is authoritative; enrichment by DOI must not displace it.
    const paper = papers.find((candidate) => candidate.providers.includes("garuda"));
    if (!paper) {
      throw new Error(
        `No matching record for GARUDA article ${identifier.value} (${outcomeSummary})`,
      );
    }
    return { paper, errors };
  }
  if (identifier.type === "ieee") {
    // IEEE detail is authoritative; DOI enrichment must not displace it.
    const paper = papers.find((candidate) => candidate.providers.includes("ieee"));
    if (!paper) {
      throw new Error(
        `No matching record for IEEE article ${identifier.value} (${outcomeSummary})`,
      );
    }
    return { paper, errors };
  }
  throw new Error(`No paper found for ${id} (${outcomeSummary})`);
}

export const paperDetailTool = {
  name: "paper_detail",
  label: "Paper Detail",
  description:
    "Resolve one identifier — a DOI, arXiv id, GARUDA id/URL, `ieee:<articleNumber>` or an ieeexplore.ieee.org/document/<articleNumber> URL, or a paper URL — to a complete record. " +
    "Fans out across Crossref, OpenAlex, Semantic Scholar (and arXiv for arXiv ids), merges fields by " +
    "provider quality, and returns the full untruncated abstract.",
  promptSnippet:
    "Resolve a DOI, arXiv id, GARUDA id/URL, `ieee:<articleNumber>` or an ieeexplore.ieee.org/document/<articleNumber> URL, or paper URL to a full paper record",
  parameters: Type.Object({
    id: Type.String({
      description:
        "DOI, arXiv id, GARUDA id/URL, `ieee:<articleNumber>` or an ieeexplore.ieee.org/document/<articleNumber> URL, or a URL to resolve.",
    }),
  }),
  outputSchema: Type.Object({
    paper: Paper,
    errors: Type.Array(ProviderError),
  }),
  async execute(_toolCallId: string, params: { id: string }) {
    let payload: { paper: Paper; errors: ProviderError[] };
    try {
      payload = await resolvePaperDetail(params.id);
    } catch (error) {
      return fail(`Error: ${messageOf(error)}`);
    }
    return {
      content: [{ type: "text" as const, text: renderPapers([payload.paper], payload.errors) }],
      structuredContent: payload,
      isError: false,
      details: {},
    };
  },
};
