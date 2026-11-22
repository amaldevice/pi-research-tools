import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Value } from "typebox/value";
import { academicSearchTool } from "./tools/academic-search.js";
import { AcademicSearchPayload } from "./types.js";
import registerExtension from "./index.js";

const arxivXml = readFileSync(new URL("./providers/fixtures/arxiv-search.xml", import.meta.url), "utf8");
const crossrefJson = readFileSync(new URL("./providers/fixtures/crossref-search.json", import.meta.url), "utf8");

type FetchOverrides = {
  crossref?: () => Promise<Response>;
  arxiv?: () => Promise<Response>;
};

function stubProviders(overrides: FetchOverrides = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("api.crossref.org")) {
      return overrides.crossref
        ? overrides.crossref()
        : Promise.resolve(new Response(crossrefJson, { status: 200 }));
    }
    if (url.includes("export.arxiv.org")) {
      return overrides.arxiv
        ? overrides.arxiv()
        : Promise.resolve(new Response(arxivXml, { status: 200 }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("academic_search tool", () => {
  it("returns a rendering and a schema-valid payload from the two provider responses", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", {
      query: "retrieval augmented generation",
      numResults: 20,
    });

    const payload = result.structuredContent;
    expect(Value.Check(AcademicSearchPayload, payload)).toBe(true);
    expect(payload.query).toBe("retrieval augmented generation");
    expect(payload.providers).toEqual(["crossref", "arxiv"]);
    expect(payload.errors).toEqual([]);
    expect(payload.results.length).toBeGreaterThan(0);
    expect(result.content[0].text).toContain("### 1. Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks");
    expect(result.content[0].text).toContain("URL: https://doi.org/10.48550/arXiv.2005.11401");
    expect(result.isError).toBe(false);
  });

  it("dedups by DOI and takes guidance fields from Crossref, preprint fields from arXiv", async () => {
    stubProviders();

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    const doi = "10.48550/arXiv.2005.11401";
    expect(payload.results.filter((paper) => paper.doi === doi)).toHaveLength(1);

    const rag = payload.results.find((paper) => paper.doi === doi)!;
    expect(rag.title).toBe("Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks");
    expect(rag.authors).toEqual(["Patrick Lewis", "Ethan Perez"]);
    expect(rag.year).toBe(2020);
    expect(rag.venue).toBe("NeurIPS");
    expect(rag.doi).toBe(doi);
    expect(rag.arxivId).toBe("2005.11401");
    expect(rag.pdfUrl).toBe("http://arxiv.org/pdf/2005.11401v2");
    expect(rag.providers).toEqual(["crossref", "arxiv"]);
  });

  it("merges papers with no DOI by normalized title", async () => {
    stubProviders();

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    const title = "A Crossref Paper Without DOI";
    expect(payload.results.filter((paper) => paper.title === title)).toHaveLength(1);
    const merged = payload.results.find((paper) => paper.title === title)!;
    expect(merged.providers).toEqual(["crossref", "arxiv"]);
    expect(merged.arxivId).toBe("2103.00002");
    expect(merged.pdfUrl).toBe("http://arxiv.org/pdf/2103.00002v1");
  });

  it("keeps the longest abstract and marks it truncated at 400 characters", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });
    const rag = result.structuredContent.results.find(
      (paper) => paper.doi === "10.48550/arXiv.2005.11401"
    )!;

    expect(rag.abstract?.startsWith("LONG ARXIV ABSTRACT:")).toBe(true);
    expect(rag.abstract).toHaveLength(400);
    expect(rag.abstractTruncated).toBe(true);
    expect(result.content[0].text).toContain("[truncated]");
  });

  it("strips HTML out of Crossref abstracts", async () => {
    stubProviders();

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    expect(payload.results.find((paper) => paper.title === "Third Crossref Work")?.abstract)
      .toBe("HTML abstract with bold text & entities.");
  });

  it("renders at most ten papers even when the payload carries more", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(result.structuredContent.results).toHaveLength(12);
    const headings = result.content[0].text.match(/^### \d+\. /gm) ?? [];
    expect(headings).toHaveLength(10);
    expect(result.content[0].text).toContain("### 10. ");
    expect(result.content[0].text).not.toContain("### 11. ");
  });

  it("reports a failing provider without dropping the other provider's papers", async () => {
    stubProviders({
      crossref: async () => {
        throw new Error("Crossref offline");
      },
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.errors).toEqual([
      { provider: "crossref", message: "Crossref offline" },
    ]);
    expect(result.structuredContent.providers).toEqual(["arxiv"]);
    expect(result.structuredContent.results).toHaveLength(6);
    expect(result.content[0].text).toContain("Error: [crossref] Crossref offline");
    expect(result.content[0].text).toContain("### 6. Fourth arXiv Only Work");
  });

  it("fans out to one provider when one is selected", async () => {
    const fetchMock = stubProviders();

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 5,
      provider: "arxiv",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.structuredContent.providers).toEqual(["arxiv"]);
    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.content[0].text).toContain("### 1. Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks (arXiv)");
  });

  it("sends CROSSREF_MAILTO to the Crossref polite pool when configured", async () => {
    vi.stubEnv("CROSSREF_MAILTO", "researcher@example.org");
    const fetchMock = stubProviders();

    await academicSearchTool.execute("call-1", { query: "rag", numResults: 5, provider: "crossref" });

    const crossrefUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(crossrefUrl.searchParams.get("mailto")).toBe("researcher@example.org");
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "academic_search")).toBe(academicSearchTool);
  });
});
