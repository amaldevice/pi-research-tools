import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import type { Paper } from "../types.js";
import { createDeepResearchTool, type DeepResearchPayload } from "./deep-research.js";

function paper(overrides: Partial<Paper> = {}): Paper {
  return {
    title: "Widget Cache Study",
    url: "https://doi.org/10.1234/widget",
    doi: "10.1234/widget",
    arxivId: "2401.00001",
    authors: ["Ada Lovelace", "Alan Turing", "Grace Hopper", "Edsger Dijkstra"],
    venue: "Journal of Widgets",
    year: 2024,
    abstract:
      "The widget cache study shows widget cache entries stored efficiently for engineers. " +
      "Widget cache alpha findings improve widget cache hit rates in production systems. " +
      "Widget cache beta measurements confirm widget cache tuning reduces latency noticeably.",
    providers: ["arxiv"],
    ...overrides,
  };
}

function webResult(url: string, title = url) {
  return { title, url, snippet: "snippet", engine: "stub" };
}

/** searchWeb stub returning a payload shaped like the real one. */
function stubWeb(resultsFor: (query: string) => unknown[]) {
  const calls: string[] = [];
  const searchWeb = async (params: { query: string }) => {
    calls.push(params.query);
    return {
      payload: {
        query: params.query,
        engine: "stub",
        results: resultsFor(params.query),
        fallbacks: [],
        tried: ["stub"],
        filters: { domains: "none" as const, recency: "none" as const },
        provenance: "untrusted_web_data" as const,
      },
      isError: false,
    };
  };
  return { calls, searchWeb };
}

const PAGE_TEXT =
  "# Web Guide\n\nThe widget cache stores widget cache entries efficiently for engineers. " +
  "Widget cache tuning improves widget cache hit rates in production systems. " +
  "Widget cache measurements confirm widget cache latency drops under load.";

function stubRead(pages: Record<string, string>) {
  const calls: string[] = [];
  const readPage = async (url: string) => {
    calls.push(url);
    return {
      url,
      finalUrl: url,
      title: url,
      text: pages[url] ?? PAGE_TEXT,
      contentType: "text/markdown",
    };
  };
  return { calls, readPage };
}

type AcademicStub = (
  query: string,
  numResults?: number,
) => Promise<{
  query: string;
  providers: string[];
  results: Paper[];
  errors: { provider: string; message: string }[];
}>;

/** Healthy fan-out stub: three Providers answered, so the side is not degraded. */
function healthyAcademic(papersFor: (query: string) => Paper[]): {
  calls: string[];
  searchAcademic: AcademicStub;
} {
  const calls: string[] = [];
  const searchAcademic: AcademicStub = async (query) => ({
    query,
    providers: ["arxiv", "openalex", "crossref"],
    results: papersFor(query),
    errors: [],
  });
  return { calls, searchAcademic };
}

async function run(t: ReturnType<typeof createDeepResearchTool>, params: Record<string, unknown>) {
  const result = await t.execute("call-1", params as never);
  return {
    result,
    payload: result.structuredContent as DeepResearchPayload,
    text: result.content[0].text as string,
  };
}

describe("deep_research academic sources (#115)", () => {
  it("joins Papers as abstract Passages with authors/venue/year/DOI in Payload and Rendering", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [paper()]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload, text } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    expect(Value.Check(t.outputSchema, payload)).toBe(true);
    expect(payload.sourceKinds).toEqual(["web", "academic"]);
    expect(payload.partial).toBe(false);
    const academicSource = payload.sources.find((s) => s.kind === "academic");
    expect(academicSource).toMatchObject({
      status: "abstract",
      venue: "Journal of Widgets",
      year: 2024,
      doi: "10.1234/widget",
      arxivId: "2401.00001",
      providers: ["arxiv"],
      authors: ["Ada Lovelace", "Alan Turing", "Grace Hopper"],
    });
    expect(payload.passages.some((p) => p.source === academicSource?.number)).toBe(true);
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("(2024)");
    expect(text).toContain("Widget Cache Study");
    expect(text).toContain("Journal of Widgets");
    expect(text).toContain("[academic]");
    expect(text).toContain("10.1234/widget");
    expect(text).not.toContain("Edsger Dijkstra");
  });

  it("a Paper with no abstract gives no Passage, is a listed abstract source and counts as skipped", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [
      paper(),
      paper({
        title: "Abstractless Widget Work",
        doi: "10.1234/noabstract",
        arxivId: undefined,
        abstract: undefined,
        url: "https://example.com/noabstract",
      }),
    ]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload: p2 } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    const noAbstract = p2.sources.find((s) => s.title === "Abstractless Widget Work");
    expect(noAbstract).toMatchObject({ kind: "academic", status: "abstract" });
    expect(p2.passages.some((p) => p.source === noAbstract?.number)).toBe(false);
    expect(p2.skipped.count).toBeGreaterThan(0);
    expect(p2.skipped.examples.some((e) => e.reason === "no abstract")).toBe(true);
  });

  it("dedups Papers across calls by DOI/arXiv/title into one source with union Providers", async () => {
    const web = stubWeb(() => []);
    const read = stubRead({});
    const academic: AcademicStub = async (query) => ({
      query,
      providers: ["arxiv", "openalex", "crossref"],
      results: [
        paper({
          providers: query.includes("alpha") ? ["arxiv"] : ["openalex"],
          abstract: query.includes("alpha")
            ? undefined
            : "The widget cache study shows widget cache entries stored efficiently for engineers. Widget cache tuning improves widget cache hit rates in production systems.",
        }),
      ],
      errors: [],
    });
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic,
    } as never);

    const { payload } = await run(t, {
      query: "widget cache",
      queries: ["widget cache alpha", "widget cache beta"],
      sources: ["academic"],
    });

    const academicSources = payload.sources.filter((s) => s.kind === "academic");
    expect(academicSources).toHaveLength(1);
    expect(academicSources[0].providers).toEqual(expect.arrayContaining(["arxiv", "openalex"]));
    expect(payload.passages.length).toBeGreaterThan(0);
  });

  it("caps academic calls by depth and never runs feedback Sub-queries academically", async () => {
    const webCalls: string[] = [];
    const searchWeb = async (params: { query: string; domains?: string[] }) => {
      webCalls.push(params.query);
      return {
        payload: {
          query: params.query,
          engine: "stub",
          results: [webResult("https://example.com/guide")],
          fallbacks: [],
          tried: ["stub"],
          filters: { domains: "none" as const, recency: "none" as const },
          provenance: "untrusted_web_data" as const,
        },
        isError: false,
      };
    };
    const read = stubRead({});
    const academicCalls: string[] = [];
    const searchAcademic: AcademicStub = async (query, numResults) => {
      academicCalls.push(query);
      expect(numResults).toBe(8);
      return {
        query,
        providers: ["arxiv", "openalex", "crossref"],
        results: [paper()],
        errors: [],
      };
    };
    const t = createDeepResearchTool({
      searchWeb,
      readPage: read.readPage,
      searchAcademic,
    } as never);

    // standard with 4 caller Sub-queries: web runs all 4, academic capped at 3 in order.
    await run(t, {
      query: "widget cache",
      queries: ["q one", "q two", "q three", "q four"],
      sources: ["web", "academic"],
      depth: "standard",
    });
    expect(webCalls).toEqual(["q one", "q two", "q three", "q four"]);
    expect(academicCalls).toEqual(["q one", "q two", "q three"]);

    // deep feedback round: web gets feedback Sub-queries, academic does not.
    webCalls.length = 0;
    academicCalls.length = 0;
    const feedbackWeb = async (params: { query: string }) => {
      webCalls.push(params.query);
      return {
        payload: {
          query: params.query,
          engine: "stub",
          results: [
            {
              title: "Guide",
              url: "https://example.com/guide",
              snippet: "widget cache latency tuning throughput sizing",
              engine: "stub",
            },
          ],
          fallbacks: [],
          tried: ["stub"],
          filters: { domains: "none" as const, recency: "none" as const },
          provenance: "untrusted_web_data" as const,
        },
        isError: false,
      };
    };
    const t2 = createDeepResearchTool({
      searchWeb: feedbackWeb,
      readPage: read.readPage,
      searchAcademic,
    } as never);
    const { payload: p2 } = await run(t2, {
      query: "How does WidgetCache latency scale?",
      sources: ["web", "academic"],
      depth: "deep",
    });
    const subTexts = p2.subQueries.map((s) => s.text);
    expect(subTexts.length).toBeGreaterThan(3); // feedback round happened
    expect(academicCalls).toHaveLength(3);
    expect(academicCalls).toEqual(subTexts.slice(0, 3)); // first round only, in order
    expect(academicCalls).not.toEqual(expect.arrayContaining(subTexts.slice(3)));
  });

  it("shares one ranking capped at 6 of 12 per kind when both kinds are present", async () => {
    const sentences = (seed: string) =>
      [0, 1, 2, 3, 4, 5]
        .map(
          (i) =>
            `widget cache ${seed}token${i} provides detailed widget cache guidance for engineers.`,
        )
        .join(" ");
    const webPages: Record<string, string> = {};
    const webResults: ReturnType<typeof webResult>[] = [];
    for (let h = 0; h < 4; h++) {
      const url = `https://host${h}.example.com/page`;
      webPages[url] = `# Host ${h}\n\n${sentences(`web${h}`)}`;
      webResults.push(webResult(url));
    }
    const web = stubWeb(() => webResults);
    const read = stubRead(webPages);
    const papers: Paper[] = [0, 1, 2, 3].map((i) =>
      paper({
        title: `Paper ${i}`,
        doi: `10.1234/p${i}`,
        arxivId: `2401.0000${i}`,
        url: `https://doi.org/10.1234/p${i}`,
        abstract: sentences(`paper${i}`),
      }),
    );
    const academic = healthyAcademic(() => papers);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    expect(payload.passages).toHaveLength(12);
    const byKind = { web: 0, academic: 0 };
    for (const p of payload.passages) {
      const s = payload.sources.find((src) => src.number === p.source);
      if (s?.kind === "academic") byKind.academic++;
      else byKind.web++;
    }
    expect(byKind).toEqual({ web: 6, academic: 6 });
  });

  it("lets web take more than 6 when academic contributes no candidate Passages", async () => {
    const sentences = (seed: string) =>
      [0, 1, 2, 3, 4, 5]
        .map(
          (i) =>
            `widget cache ${seed}token${i} provides detailed widget cache guidance for engineers.`,
        )
        .join(" ");
    const webPages: Record<string, string> = {};
    const webResults: ReturnType<typeof webResult>[] = [];
    for (let h = 0; h < 4; h++) {
      const url = `https://host${h}.example.com/page`;
      webPages[url] = `# Host ${h}\n\n${sentences(`solo${h}`)}`;
      webResults.push(webResult(url));
    }
    const web = stubWeb(() => webResults);
    const read = stubRead(webPages);
    // Three Providers answered (not degraded) but abstracts never mention the query terms.
    const academic = healthyAcademic(() => [
      paper({
        abstract:
          "Gardening weather cooking travel music sports history geography filler text about unrelated topics entirely.",
      }),
    ]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    expect(payload.partial).toBe(false);
    expect(payload.passages.length).toBeGreaterThan(6);
    expect(
      payload.passages.every(
        (p) => payload.sources.find((s) => s.number === p.source)?.kind === "web",
      ),
    ).toBe(true);
  });

  it("notes domain filters apply to web only when set with academic included", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [paper()]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const withDomains = await run(t, {
      query: "widget cache",
      sources: ["web", "academic"],
      domains: ["example.com"],
    });
    expect(withDomains.text).toContain("domain filters apply to web sources only");

    const webOnly = await run(t, {
      query: "widget cache",
      sources: ["web"],
      domains: ["example.com"],
    });
    expect(webOnly.text).not.toContain("domain filters apply to web sources only");

    const noDomains = await run(t, { query: "widget cache", sources: ["web", "academic"] });
    expect(noDomains.text).not.toContain("domain filters apply to web sources only");
  });

  it("applies recency to Papers by year and keeps year-less Papers", async () => {
    const web = stubWeb(() => []);
    const read = stubRead({});
    const academic = healthyAcademic(() => [
      paper({
        title: "Ancient Widget Work",
        year: 2001,
        doi: "10.1234/old",
        arxivId: "2001.00001",
      }),
      paper({
        title: "Undated Widget Work",
        year: undefined,
        doi: "10.1234/undated",
        arxivId: "2402.00002",
      }),
      paper({
        title: "Recent Widget Work",
        year: 2099,
        doi: "10.1234/recent",
        arxivId: "2403.00003",
      }),
    ]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload } = await run(t, {
      query: "widget cache",
      sources: ["academic"],
      recency: "year",
    });

    const titles = payload.sources.map((s) => s.title);
    expect(titles).not.toContain("Ancient Widget Work");
    expect(titles).toContain("Undated Widget Work");
    expect(titles).toContain("Recent Widget Work");
  });

  it("does not read a web URL that identifies a returned Paper; web-only sources read it normally", async () => {
    const arxivUrl = "https://arxiv.org/abs/2401.00001";
    const doiUrl = "https://doi.org/10.1234/widget";
    const web = stubWeb(() => [
      webResult(arxivUrl, "arXiv copy"),
      webResult(doiUrl, "DOI copy"),
      webResult("https://example.com/guide", "Guide"),
    ]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [paper()]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const both = await run(t, { query: "widget cache", sources: ["web", "academic"] });
    expect(read.calls).toEqual(["https://example.com/guide"]);
    expect(
      both.payload.sources.some(
        (s) => s.kind === "web" && (s.url === arxivUrl || s.url === doiUrl),
      ),
    ).toBe(false);
    expect(both.payload.skipped.examples.some((e) => e.reason.includes("academic"))).toBe(true);

    read.calls.length = 0;
    const webOnly = await run(t, { query: "widget cache", sources: ["web"] });
    expect(read.calls).toContain(arxivUrl);
    expect(read.calls).toContain(doiUrl);
    expect(webOnly.payload.sources.some((s) => s.url === arxivUrl)).toBe(true);
  });

  it("sets partial when the academic side degraded (<3 Providers and <3 Papers)", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const searchAcademic: AcademicStub = async (query) => ({
      query,
      providers: ["arxiv"],
      results: [paper()],
      errors: [{ provider: "ieee", message: "timeout after 8000ms" }],
    });
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic,
    } as never);

    const { payload, text } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    expect(payload.partial).toBe(true);
    expect(payload.partialReason).toContain("academic");
    expect(text).toContain("partial:");
  });

  it("sets partial when academicSearch throws", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const searchAcademic: AcademicStub = async () => {
      throw new Error("academic_search: all providers failed");
    };
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic,
    } as never);

    const { payload, result } = await run(t, {
      query: "widget cache",
      sources: ["web", "academic"],
    });

    expect(payload.partial).toBe(true);
    expect(payload.partialReason).toContain("academic");
    expect(result.isError).toBe(false); // web Passages were gathered
  });

  it("does not set partial for one Provider timing out when the side otherwise answered", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const searchAcademic: AcademicStub = async (query) => ({
      query,
      providers: ["arxiv", "openalex", "crossref"],
      results: [paper()],
      errors: [{ provider: "ieee", message: "timeout after 8000ms" }],
    });
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic,
    } as never);

    const { payload } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    expect(payload.partial).toBe(false);
  });

  it("sources=academic runs no web searches or reads and digests abstracts only", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [paper()]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload } = await run(t, { query: "widget cache", sources: ["academic"] });

    expect(payload.sourceKinds).toEqual(["academic"]);
    expect(web.calls).toEqual([]);
    expect(read.calls).toEqual([]);
    expect(payload.passages.length).toBeGreaterThan(0);
    expect(payload.sources.every((s) => s.kind === "academic")).toBe(true);
  });

  it("defaults sources to both and accepts the string form", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [paper()]);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const defaulted = await run(t, { query: "widget cache" });
    expect(defaulted.payload.sourceKinds).toEqual(["web", "academic"]);

    const asString = await run(t, { query: "widget cache", sources: "web,academic" as never });
    expect(asString.payload.sourceKinds).toEqual(["web", "academic"]);

    const bothWord = await run(t, { query: "widget cache", sources: "both" as never });
    expect(bothWord.payload.sourceKinds).toEqual(["web", "academic"]);
  });

  it("does not page-cache academic sources (only web read pages are cached)", async () => {
    const web = stubWeb(() => [webResult("https://example.com/guide")]);
    const read = stubRead({});
    const academic = healthyAcademic(() => [paper()]);
    const cachedUrls: string[] = [];
    const pageCache = { put: (url: string) => void cachedUrls.push(url), get: () => undefined };
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
      pageCache,
    } as never);

    const { payload } = await run(t, { query: "widget cache", sources: ["web", "academic"] });

    expect(payload.passages.length).toBeGreaterThan(0);
    expect(cachedUrls).toEqual(["https://example.com/guide"]);
  });

  it("rejects an unknown sources value as a config error", async () => {
    const web = stubWeb(() => []);
    const read = stubRead({});
    const academic = healthyAcademic(() => []);
    const t = createDeepResearchTool({
      searchWeb: web.searchWeb,
      readPage: read.readPage,
      searchAcademic: academic.searchAcademic,
    } as never);

    const { payload, result } = await run(t, {
      query: "widget cache",
      sources: ["bogus"] as never,
    });

    expect(result.isError).toBe(true);
    expect(payload.errors[0]).toMatchObject({ kind: "config" });
    expect(payload.errors[0].message).toContain("sources");
  });
});
