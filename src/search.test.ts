import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Value } from "typebox/value";
import { resetArxivThrottle } from "./providers/arxiv.js";
import { academicSearchTool } from "./tools/academic-search.js";
import { AcademicSearchPayload } from "./types.js";
import registerExtension from "./index.js";

const arxivXml = readFileSync(
  new URL("./providers/fixtures/arxiv-search.xml", import.meta.url),
  "utf8",
);
const crossrefJson = readFileSync(
  new URL("./providers/fixtures/crossref-search.json", import.meta.url),
  "utf8",
);
const openalexJson = readFileSync(
  new URL("./providers/fixtures/openalex-search.json", import.meta.url),
  "utf8",
);
const s2Json = readFileSync(
  new URL("./providers/fixtures/semantic-scholar-search.json", import.meta.url),
  "utf8",
);
const garudaHtml = readFileSync(
  new URL("./providers/fixtures/garuda-search.html", import.meta.url),
  "utf8",
);
const garudaChangedHtml = readFileSync(
  new URL("./providers/fixtures/garuda-search-changed.html", import.meta.url),
  "utf8",
);
const garudaEmptyHtml = readFileSync(
  new URL("./providers/fixtures/garuda-search-empty.html", import.meta.url),
  "utf8",
);
const ieeeJson = readFileSync(
  new URL("./providers/fixtures/ieee-search.json", import.meta.url),
  "utf8",
);

const EMPTY_ARXIV_XML =
  '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

type FetchOverrides = {
  crossref?: () => Promise<Response>;
  arxiv?: () => Promise<Response>;
  openalex?: () => Promise<Response>;
  semanticScholar?: () => Promise<Response>;
  garuda?: () => Promise<Response>;
  ieee?: () => Promise<Response>;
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
    if (url.includes("api.openalex.org")) {
      return overrides.openalex
        ? overrides.openalex()
        : Promise.resolve(new Response(openalexJson, { status: 200 }));
    }
    if (url.includes("api.semanticscholar.org")) {
      return overrides.semanticScholar
        ? overrides.semanticScholar()
        : Promise.resolve(new Response(s2Json, { status: 200 }));
    }
    if (url.includes("garuda.kemdiktisaintek.go.id")) {
      return overrides.garuda
        ? overrides.garuda()
        : Promise.resolve(new Response(garudaEmptyHtml, { status: 200 }));
    }
    if (url.includes("ieeexplore.ieee.org")) {
      return overrides.ieee ? overrides.ieee() : Promise.resolve(jsonResponse({ records: [] }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  // The arXiv throttle spans calls; reset it so offline tests never wait three seconds.
  resetArxivThrottle();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("academic_search tool", () => {
  it("returns a rendering and a schema-valid payload from the four provider responses", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", {
      query: "retrieval augmented generation",
      numResults: 20,
    });

    const payload = result.structuredContent;
    expect(Value.Check(AcademicSearchPayload, payload)).toBe(true);
    expect(payload.query).toBe("retrieval augmented generation");
    expect(payload.providers).toEqual(["crossref", "openalex", "semantic-scholar", "arxiv"]);
    expect(payload.errors).toEqual([
      { provider: "garuda", message: "no papers returned" },
      { provider: "ieee", message: "no papers returned" },
    ]);
    expect(payload.results.length).toBeGreaterThan(0);
    expect(result.content[0].text).toContain(
      "### 1. Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
    );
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
    expect(rag.providers).toEqual(["crossref", "openalex", "semantic-scholar", "arxiv"]);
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
    expect(merged.providers).toEqual(["crossref", "openalex", "semantic-scholar", "arxiv"]);
    expect(merged.arxivId).toBe("2103.00002");
    expect(merged.pdfUrl).toBe("http://arxiv.org/pdf/2103.00002v1");
  });

  it("keeps the longest abstract and marks it truncated at 400 characters", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });
    const rag = result.structuredContent.results.find(
      (paper) => paper.doi === "10.48550/arXiv.2005.11401",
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

    expect(payload.results.find((paper) => paper.title === "Third Crossref Work")?.abstract).toBe(
      "HTML abstract with bold text & entities.",
    );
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

  it("reports a failing provider without dropping the other providers' papers", async () => {
    stubProviders({
      crossref: async () => {
        throw new Error("Crossref offline");
      },
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.errors).toEqual([
      { provider: "crossref", message: "Crossref offline" },
      { provider: "garuda", message: "no papers returned" },
      { provider: "ieee", message: "no papers returned" },
    ]);
    expect(result.structuredContent.providers).toEqual(["openalex", "semantic-scholar", "arxiv"]);
    expect(result.structuredContent.results).toHaveLength(7);
    expect(result.content[0].text).toContain("Error: [crossref] Crossref offline");
    expect(result.content[0].text).toContain("### 7. Fourth arXiv Only Work");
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
    expect(result.content[0].text).toContain(
      "### 1. Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks (arXiv)",
    );
  });

  it("sends CROSSREF_MAILTO to the Crossref polite pool when configured", async () => {
    vi.stubEnv("CROSSREF_MAILTO", "researcher@example.org");
    const fetchMock = stubProviders();

    await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 5,
      provider: "crossref",
    });

    const crossrefUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(crossrefUrl.searchParams.get("mailto")).toBe("researcher@example.org");
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "academic_search")).toBe(academicSearchTool);
  });

  // --- #16: OpenAlex + Semantic Scholar fan-out ---------------------------------------

  it("reconstructs the OpenAlex inverted-index abstract and maps fields in its parser", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "openalex",
    });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.providers).toEqual(["openalex"]);
    const rag = result.structuredContent.results.find(
      (paper) => paper.doi === "10.48550/arXiv.2005.11401",
    )!;
    expect(rag.abstract).toBe(
      "OpenAlex reconstructed abstract; citationCount comes from OpenAlex alone.",
    );
    expect(rag.url).toBe("https://doi.org/10.48550/arXiv.2005.11401");
    expect(rag.title).toBe("Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks");
    expect(rag.authors).toEqual(["Patrick Lewis", "Ethan Perez", "Aleksandra Piktus"]);
    expect(rag.venue).toBe("NeurIPS");
    expect(rag.year).toBe(2020);
    expect(rag.citationCount).toBe(12841);
    expect(rag.pdfUrl).toBeUndefined();
    expect(rag.providers).toEqual(["openalex"]);
    expect(result.content[0].text).toContain("OpenAlex reconstructed abstract");
  });

  it("sends OPENALEX_API_KEY as api_key when configured", async () => {
    vi.stubEnv("OPENALEX_API_KEY", "test-openalex-key");
    const fetchMock = stubProviders();

    await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 5,
      provider: "openalex",
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get("api_key")).toBe("test-openalex-key");
    expect(url.searchParams.get("mailto")).toBeNull();
  });

  it("uses Semantic Scholar tldr.text as an abstract fallback and never copies its citationCount", async () => {
    stubProviders();

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "semantic-scholar",
    });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.providers).toEqual(["semantic-scholar"]);
    expect(result.structuredContent.results).toHaveLength(3);

    const rag = result.structuredContent.results[0];
    expect(rag.title).toBe("Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks");
    expect(rag.abstract).toBe("Short Semantic Scholar abstract for RAG.");
    expect(rag.doi).toBe("10.48550/arXiv.2005.11401");
    expect(rag.url).toBe("https://doi.org/10.48550/arXiv.2005.11401");
    expect(rag.arxivId).toBe("2005.11401");
    expect(rag.authors).toEqual(["Patrick Lewis", "Ethan Perez", "Aleksandra Piktus"]);
    expect(rag.providers).toEqual(["semantic-scholar"]);

    const noDoi = result.structuredContent.results.find(
      (paper) => paper.title === "A Crossref Paper Without DOI",
    )!;
    expect(noDoi.abstract).toBe("S2 TLDR for no-DOI paper.");
    expect(noDoi.doi).toBeUndefined();

    const firstArxivOnly = result.structuredContent.results.find(
      (paper) => paper.title === "First arXiv Only Work",
    )!;
    expect(firstArxivOnly.arxivId).toBe("2104.11111");
    expect(firstArxivOnly.pdfUrl).toBe("https://semanticscholar.org/pdf/first-arxiv-only");

    for (const paper of result.structuredContent.results) {
      expect(paper.citationCount).toBeUndefined();
    }
  });

  it("keeps the longest abstract when several providers supply one", async () => {
    stubProviders({
      crossref: () => Promise.resolve(jsonResponse({ message: { items: [] } })),
      openalex: () =>
        Promise.resolve(
          jsonResponse({
            results: [
              {
                id: "https://openalex.org/W1",
                title: "Shared Abstract Paper",
                doi: "https://doi.org/10.1000/shared",
                authorships: [],
                abstract_inverted_index: { abstract: [1], OpenAlex: [0], "here.": [2] },
              },
            ],
          }),
        ),
      semanticScholar: () =>
        Promise.resolve(
          jsonResponse({
            data: [
              {
                paperId: "s2-shared",
                title: "Shared Abstract Paper",
                externalIds: { DOI: "10.1000/shared" },
                authors: [],
                abstract: "Semantic Scholar has the longest abstract of them all by far.",
              },
            ],
          }),
        ),
      arxiv: () =>
        Promise.resolve(
          new Response(
            '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry>' +
              "<id>http://arxiv.org/abs/1234.56789v1</id><title>Shared Abstract Paper</title>" +
              "<summary>arXiv abstract.</summary></entry></feed>",
            { status: 200 },
          ),
        ),
    });

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    expect(payload.results).toHaveLength(1);
    expect(payload.results[0].abstract).toBe(
      "Semantic Scholar has the longest abstract of them all by far.",
    );
    expect(payload.results[0].providers).toEqual(["openalex", "semantic-scholar", "arxiv"]);
  });

  it("gives arXiv's arxivId precedence over Semantic Scholar's", async () => {
    stubProviders({
      crossref: () => Promise.resolve(jsonResponse({ message: { items: [] } })),
      openalex: () => Promise.resolve(jsonResponse({ results: [] })),
      semanticScholar: () =>
        Promise.resolve(
          jsonResponse({
            data: [
              {
                paperId: "s2-precedence",
                title: "Precedence Paper",
                externalIds: { ArXiv: "9999.99999v1" },
                authors: [],
                abstract: "S2 abstract.",
              },
            ],
          }),
        ),
      arxiv: () =>
        Promise.resolve(
          new Response(
            '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry>' +
              "<id>http://arxiv.org/abs/1234.56789v1</id><title>Precedence Paper</title>" +
              "<summary>arXiv abstract.</summary></entry></feed>",
            { status: 200 },
          ),
        ),
    });

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    expect(payload.results).toHaveLength(1);
    expect(payload.results[0].arxivId).toBe("1234.56789");
    expect(payload.results[0].providers).toEqual(["semantic-scholar", "arxiv"]);
  });

  it("takes citationCount only from the OpenAlex contribution", async () => {
    stubProviders();

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    const rag = payload.results.find((paper) => paper.doi === "10.48550/arXiv.2005.11401")!;
    expect(rag.citationCount).toBe(12841);
    expect(rag.providers).toContain("semantic-scholar");
  });

  it("does not take citationCount from a non-OpenAlex provider when OpenAlex has none", async () => {
    stubProviders({
      crossref: () => Promise.resolve(jsonResponse({ message: { items: [] } })),
      openalex: () =>
        Promise.resolve(
          jsonResponse({
            results: [
              {
                id: "https://openalex.org/W1",
                title: "Count Paper",
                doi: "https://doi.org/10.1000/count",
                authorships: [],
                open_access: null,
              },
            ],
          }),
        ),
      semanticScholar: () =>
        Promise.resolve(
          jsonResponse({
            data: [
              {
                paperId: "s2-count",
                title: "Count Paper",
                externalIds: { DOI: "10.1000/count" },
                authors: [],
                abstract: "S2 abstract.",
                citationCount: 99999,
              },
            ],
          }),
        ),
      arxiv: () => Promise.resolve(new Response(EMPTY_ARXIV_XML, { status: 200 })),
    });

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    expect(payload.results).toHaveLength(1);
    expect(payload.results[0].citationCount).toBeUndefined();
    expect(payload.results[0].providers).toEqual(["openalex", "semantic-scholar"]);
  });

  it("dedups a DOI-shared paper across all four providers into one record", async () => {
    stubProviders();

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    const matches = payload.results.filter((paper) => paper.doi === "10.48550/arXiv.2005.11401");
    expect(matches).toHaveLength(1);
    expect(matches[0].providers).toEqual(["crossref", "openalex", "semantic-scholar", "arxiv"]);
  });

  it("dedups by arxivId when neither provider has a DOI", async () => {
    stubProviders();

    const { structuredContent: payload } = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
    });

    const matches = payload.results.filter((paper) => paper.title === "First arXiv Only Work");
    expect(matches).toHaveLength(1);
    expect(matches[0].doi).toBeUndefined();
    expect(matches[0].arxivId).toBe("2104.11111");
    expect(matches[0].providers).toEqual(["semantic-scholar", "arxiv"]);
  });

  it("leaves the other providers' papers when Semantic Scholar fails", async () => {
    stubProviders({
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.errors).toEqual([
      { provider: "semantic-scholar", message: "S2 offline" },
      { provider: "garuda", message: "no papers returned" },
      { provider: "ieee", message: "no papers returned" },
    ]);
    expect(result.structuredContent.providers).toEqual(["crossref", "openalex", "arxiv"]);
    expect(result.structuredContent.results.length).toBeGreaterThan(0);
    expect(
      result.structuredContent.results.some((paper) => paper.doi === "10.48550/arXiv.2005.11401"),
    ).toBe(true);
    expect(result.content[0].text).toContain("Error: [semantic-scholar] S2 offline");
  });
});

// --- #17: GARUDA + IEEE fan-out ---------------------------------------------

describe("academic_search tool with GARUDA and IEEE", () => {
  it("treats a single provider's empty 200 as a total failure", async () => {
    stubProviders();

    await expect(
      academicSearchTool.execute("call-1", {
        query: "rag",
        numResults: 20,
        provider: "garuda",
      }),
    ).rejects.toThrow(/all 1 providers failed/);
  });

  it("maps GARUDA fields into clean Papers, keeping a no-DOI article and a bare DOI", async () => {
    stubProviders({ garuda: () => Promise.resolve(new Response(garudaHtml, { status: 200 })) });

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "garuda",
    });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    const payload = result.structuredContent;
    expect(payload.providers).toEqual(["garuda"]);
    expect(payload.errors).toEqual([]);
    expect(payload.results).toHaveLength(3);

    const withDoi = payload.results[0];
    expect(withDoi.title).toBe("Pengaruh Retrieval Augmented Generation pada Sistem Tanya Jawab");
    expect(withDoi.authors).toEqual(["Ahmad Fauzi", "Dewi Lestari"]);
    expect(withDoi.venue).toBe("Jurnal Ilmu Komputer, Vol. 12 No. 1 (2024)");
    expect(withDoi.abstract).toBe(
      "Penelitian ini mengusulkan pendekatan retrieval augmented generation untuk meningkatkan akurasi sistem tanya jawab.",
    );
    expect(withDoi.doi).toBe("10.24843/garuda.2024.001");
    expect(withDoi.url).toBe("https://garuda.kemdiktisaintek.go.id/documents/detail/245678");
    expect(withDoi.pdfUrl).toBe(
      "https://garuda.kemdiktisaintek.go.id/documents/detail/245678/download",
    );
    expect(withDoi.providers).toEqual(["garuda"]);

    const noDoi = payload.results[1];
    expect(noDoi.title).toBe("A Survey of Retrieval-Augmented Generation");
    expect(noDoi.doi).toBeUndefined();
    expect(noDoi.authors).toEqual(["Budi Santoso"]);
    expect(noDoi.abstract).toBe(
      "A survey of retrieval augmented generation techniques and their evaluation.",
    );
    expect(noDoi.pdfUrl).toBeUndefined();

    const missing = payload.results[2];
    expect(missing.title).toBe("Catatan Singkat tanpa Abstrak");
    expect(missing.authors).toEqual([]);
    expect(missing.doi).toBeUndefined();
    expect(missing.abstract).toBeUndefined();

    expect(result.content[0].text).toContain(
      "### 1. Pengaruh Retrieval Augmented Generation pada Sistem Tanya Jawab",
    );
    expect(result.content[0].text).not.toContain(
      "### 1. Pengaruh Retrieval Augmented Generation pada Sistem Tanya Jawab — Ahmad Fauzi",
    );
  });

  it("maps IEEE records into clean Papers with document URLs and bare DOIs", async () => {
    stubProviders({ ieee: () => Promise.resolve(jsonResponse(JSON.parse(ieeeJson))) });

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "ieee",
    });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    const payload = result.structuredContent;
    expect(payload.providers).toEqual(["ieee"]);
    expect(payload.errors).toEqual([]);
    expect(payload.results).toHaveLength(2);

    const first = payload.results[0];
    expect(first.title).toBe("Deep Learning for Indonesian Text Classification");
    expect(first.authors).toEqual(["Budi Santoso", "Siti Rahmawati"]);
    expect(first.venue).toBe("IEEE Access");
    expect(first.year).toBe(2023);
    expect(first.doi).toBe("10.1109/ACCESS.2023.1234567");
    expect(first.abstract).toBe(
      "We evaluate deep learning models for Indonesian text classification.",
    );
    expect(first.url).toBe("https://ieeexplore.ieee.org/document/10123456");
    expect(first.providers).toEqual(["ieee"]);

    const second = payload.results[1];
    expect(second.doi).toBe("10.1109/TKDE.2024.2345678");
    expect(second.url).toBe("https://ieeexplore.ieee.org/document/10234567");
    expect(second.title).not.toContain(" — ");

    expect(result.content[0].text).toContain(
      "### 1. Deep Learning for Indonesian Text Classification",
    );
  });

  it("keeps a no-DOI GARUDA article and merges it by normalized title with the IEEE record", async () => {
    const fetchMock = stubProviders({
      crossref: () => Promise.resolve(jsonResponse({ message: { items: [] } })),
      openalex: () => Promise.resolve(jsonResponse({ results: [] })),
      semanticScholar: () => Promise.resolve(jsonResponse({ data: [] })),
      arxiv: () => Promise.resolve(new Response(EMPTY_ARXIV_XML, { status: 200 })),
      garuda: () => Promise.resolve(new Response(garudaHtml, { status: 200 })),
      ieee: () => Promise.resolve(jsonResponse(JSON.parse(ieeeJson))),
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const payload = result.structuredContent;
    expect(payload.providers).toEqual(["garuda", "ieee"]);
    expect(payload.errors).toEqual([
      { provider: "crossref", message: "no papers returned" },
      { provider: "openalex", message: "no papers returned" },
      { provider: "semantic-scholar", message: "no papers returned" },
      { provider: "arxiv", message: "no papers returned" },
    ]);
    expect(payload.results).toHaveLength(4);

    const merged = payload.results.find(
      (paper) => paper.title === "A Survey of Retrieval-Augmented Generation",
    )!;
    expect(payload.results.filter((paper) => paper.title === merged.title)).toHaveLength(1);
    expect(merged.doi).toBe("10.1109/TKDE.2024.2345678");
    expect(merged.authors).toEqual(["Jane Doe"]);
    expect(merged.abstract).toBe(
      "A survey of retrieval augmented generation techniques and their evaluation.",
    );
    expect(merged.providers).toEqual(["ieee", "garuda"]);

    const garudaOnly = payload.results.find(
      (paper) => paper.title === "Catatan Singkat tanpa Abstrak",
    )!;
    expect(garudaOnly.doi).toBeUndefined();
    expect(garudaOnly.providers).toEqual(["garuda"]);
    expect(result.content[0].text).toContain("### 4. Catatan Singkat tanpa Abstrak");
  });

  it("leaves the other providers' papers when GARUDA and IEEE fail", async () => {
    stubProviders({
      garuda: async () => {
        throw new Error("GARUDA offline");
      },
      ieee: async () => {
        throw new Error("IEEE offline");
      },
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.errors).toEqual([
      { provider: "garuda", message: "GARUDA offline" },
      { provider: "ieee", message: "IEEE offline" },
    ]);
    expect(result.structuredContent.providers).toEqual([
      "crossref",
      "openalex",
      "semantic-scholar",
      "arxiv",
    ]);
    expect(result.structuredContent.results.length).toBeGreaterThan(0);
    expect(result.content[0].text).toContain("Error: [garuda] GARUDA offline");
    expect(result.content[0].text).toContain("Error: [ieee] IEEE offline");
    expect(result.content[0].text).toContain("### 1. ");
  });

  it("still extracts GARUDA fields when the listing markup changes attribute order", async () => {
    stubProviders({
      garuda: () => Promise.resolve(new Response(garudaChangedHtml, { status: 200 })),
    });

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "garuda",
    });

    expect(Value.Check(AcademicSearchPayload, result.structuredContent)).toBe(true);
    expect(result.structuredContent.providers).toEqual(["garuda"]);
    expect(result.structuredContent.results).toHaveLength(1);
    const paper = result.structuredContent.results[0];
    expect(paper.title).toBe("Implementasi RAG pada Perpustakaan Digital");
    expect(paper.authors).toEqual(["Rangga Pratama"]);
    expect(paper.venue).toBe("Jurnal Rekayasa");
    expect(paper.abstract).toBe(
      "Changed markup variant: implementasi retrieval augmented generation pada perpustakaan digital.",
    );
    expect(paper.doi).toBe("10.24843/garuda.2025.002");
    expect(paper.pdfUrl).toBe("https://garuda.kemdiktisaintek.go.id/documents/detail/245681/pdf");
  });
});
