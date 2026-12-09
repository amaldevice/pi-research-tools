import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetArxivThrottle } from "../providers/arxiv.js";
import { detectIdentifier } from "../identifiers.js";
import { paperDetailTool } from "./paper-detail.js";
import registerExtension from "../index.js";

type Route = [RegExp, unknown];

function asResponse(body: unknown): Response {
  if (body instanceof Response) return body;
  if (typeof body === "string") return new Response(body, { status: 200 });
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Stub global fetch with first-match-wins routes; unmatched URLs return 404. */
function stubFetch(routes: Route[]) {
  const calls: string[] = [];
  const mock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const match = routes.find(([pattern]) => pattern.test(url));
    return match ? asResponse(match[1]) : new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", mock);
  return { mock, calls };
}

const LONG_ABSTRACT =
  "Long OpenAlex abstract with plenty of detail about retrieval and reasoning. ".repeat(8);
const MEDIUM_ABSTRACT =
  "Semantic Scholar abstract that is shorter than the OpenAlex one but still substantial. ".repeat(
    6,
  );

function inverted(text: string): Record<string, number[]> {
  const index: Record<string, number[]> = {};
  text.split(" ").forEach((word, i) => {
    (index[word] ??= []).push(i);
  });
  return index;
}

const crossrefWork = {
  status: "ok",
  message: {
    DOI: "10.1234/abc",
    title: ["Crossref Title"],
    author: [{ given: "Ada", family: "Lovelace" }],
    "container-title": ["Crossref Journal"],
    published: { "date-parts": [[2020, 3, 1]] },
    abstract: "Short Crossref abstract.",
    URL: "https://doi.org/10.1234/abc",
  },
};

const openalexWork = {
  id: "https://openalex.org/W1",
  doi: "https://doi.org/10.1234/abc",
  title: "OpenAlex Title",
  publication_year: 2021,
  cited_by_count: 42,
  authorships: [{ author: { display_name: "Grace Hopper" } }],
  abstract_inverted_index: inverted(LONG_ABSTRACT),
  primary_location: { source: { display_name: "OpenAlex Journal" } },
  open_access: { oa_url: "https://openalex.example/full.pdf" },
};

const s2Paper = {
  paperId: "s2-1",
  title: "S2 Title",
  abstract: MEDIUM_ABSTRACT,
  year: 2022,
  venue: "S2 Venue",
  authors: [{ name: "Barbara Liskov" }],
  externalIds: { DOI: "10.1234/abc", ArXiv: "2005.11401v2" },
  openAccessPdf: { url: "https://s2.example/full.pdf" },
  url: "https://www.semanticscholar.org/paper/s2-1",
};

const crossrefRoutes: Route[] = [
  [/api\.crossref\.org\/works\/10\.1234/, crossrefWork],
  [/api\.crossref\.org\/works\?/, { message: { items: [crossrefWork.message] } }],
];
const openalexRoutes: Route[] = [
  [/api\.openalex\.org\/works\/https:\/\/doi\.org\//, openalexWork],
  [/api\.openalex\.org\/works\?/, { results: [openalexWork] }],
];
const s2Routes: Route[] = [[/api\.semanticscholar\.org\/graph\/v1\/paper\/(DOI|ARXIV):/, s2Paper]];

const garudaHtml = `
<div class="ui segment article-display">
  <div style="margin: 30px">
    <xmp>Jurnal Fisioterapi</xmp>
    <xmp>Vol 2 No 1 (2022)</xmp>
    <h3 class="ui header"><xmp>EFEKTIFITAS PLIOMETRIK PUSH UP</xmp></h3>
    <a href="/author/view/1"><xmp>Ganesa P.D. Kurniawan</xmp></a>
    <a href="/author/view/2"><xmp>Ahmad Syakib</xmp></a>
    <p>Publish Date <br>26 Apr 2022</p>
    <xmp class="abstract-article">Plyometrics is a practical exercise for lower limb rehabilitation.</xmp>
    <a href="http://download.example/pdf">Full PDF</a>
    <a href="https://journal.example/78">Original Source</a>
    <a href="https://scholar.google.com/x">Check in Google Scholar</a>
    <a href="#">DOI: 10.1234/abc</a>
  </div>
</div>
`;

beforeEach(() => {
  // Detail lookups now share the arXiv throttle; reset it so offline tests stay instant.
  resetArxivThrottle();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("detectIdentifier", () => {
  it.each([
    ["10.1234/abc", { type: "doi", value: "10.1234/abc" }],
    ["https://doi.org/10.1234/abc", { type: "doi", value: "10.1234/abc" }],
    ["doi:10.1234/abc", { type: "doi", value: "10.1234/abc" }],
    ["2005.11401", { type: "arxiv", value: "2005.11401" }],
    ["2005.11401v3", { type: "arxiv", value: "2005.11401" }],
    ["https://arxiv.org/abs/2005.11401v2", { type: "arxiv", value: "2005.11401" }],
    ["https://arxiv.org/pdf/2005.11401v2.pdf", { type: "arxiv", value: "2005.11401" }],
    ["cs/0701001v2", { type: "arxiv", value: "cs/0701001" }],
    ["3371289", { type: "garuda", value: "3371289" }],
    [
      "https://garuda.kemdiktisaintek.go.id/documents/detail/3371289",
      { type: "garuda", value: "3371289" },
    ],
    ["https://example.com/some/paper", { type: "url", value: "https://example.com/some/paper" }],
    ["https://ieeexplore.ieee.org/document/10123456", { type: "ieee", value: "10123456" }],
    [
      "http://ieeexplore.ieee.org/document/10123456?arnumber=10123456",
      { type: "ieee", value: "10123456" },
    ],
    ["https://ieeexplore.ieee.org/document/10123456/keywords", { type: "ieee", value: "10123456" }],
    ["ieee:10123456", { type: "ieee", value: "10123456" }],
    // Unprefixed digits stay GARUDA: an 8-digit IEEE-shaped number must not hijack GARUDA ids.
    ["10123456", { type: "garuda", value: "10123456" }],
  ])("detects %s", (input, expected) => {
    expect(detectIdentifier(input)).toEqual(expected);
  });

  it("fails with a clear message for unidentifiable input", () => {
    const result = detectIdentifier("just some words");
    expect(result.type).toBe("unknown");
    if (result.type === "unknown") expect(result.message).toContain("just some words");
  });
});

describe("paper_detail tool", () => {
  it("resolves a DOI with per-field precedence, a full abstract, and every contributor", async () => {
    stubFetch([...crossrefRoutes, ...openalexRoutes, ...s2Routes]);

    const result = await paperDetailTool.execute("call-1", { id: "10.1234/abc" });
    const paper = result.structuredContent!.paper;

    expect(paper.title).toBe("Crossref Title");
    expect(paper.authors).toEqual(["Ada Lovelace"]);
    expect(paper.year).toBe(2020);
    expect(paper.venue).toBe("Crossref Journal");
    expect(paper.doi).toBe("10.1234/abc");
    expect(paper.arxivId).toBe("2005.11401");
    expect(paper.pdfUrl).toBe("https://openalex.example/full.pdf");
    expect(paper.citationCount).toBe(42);
    expect(paper.abstract).toBe(LONG_ABSTRACT);
    expect(paper.abstract).toHaveLength(LONG_ABSTRACT.length);
    expect(paper.abstractTruncated).toBeUndefined();
    expect(paper.providers).toEqual(["crossref", "openalex", "semantic-scholar"]);
    expect(result.structuredContent!.errors).toEqual([]);
    expect(Value.Check(paperDetailTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("takes arxivId from arXiv ahead of Semantic Scholar and strips the version", async () => {
    const arxivXml = `<?xml version="1.0"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom">
<entry>
  <id>http://arxiv.org/abs/2005.11401v4</id>
  <title>arXiv Title</title>
  <summary>arXiv summary.</summary>
  <published>2020-05-22T00:00:00Z</published>
  <author><name>arXiv Author</name></author>
  <arxiv:doi>10.1234/abc</arxiv:doi>
  <link title="pdf" href="https://arxiv.example/pdf" />
</entry>
</feed>`;
    const s2Other = {
      ...s2Paper,
      externalIds: { DOI: "10.1234/abc", ArXiv: "2005.11499v1" },
    };
    stubFetch([
      [/export\.arxiv\.org\/api\/query/, arxivXml],
      ...crossrefRoutes,
      ...openalexRoutes,
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, s2Other],
    ]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://arxiv.org/abs/2005.11401v4",
    });
    const paper = result.structuredContent!.paper;

    expect(paper.arxivId).toBe("2005.11401");
    expect(paper.providers).toContain("arxiv");
    expect(Value.Check(paperDetailTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("resolves the arXiv DOI and queries Crossref and OpenAlex by DOI", async () => {
    const arxivXml = `<?xml version="1.0"?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom">
<entry>
  <id>http://arxiv.org/abs/2005.11401v1</id>
  <title>arXiv Title</title>
  <summary>arXiv summary.</summary>
  <arxiv:doi>10.5678/xyz</arxiv:doi>
</entry>
</feed>`;
    const crossrefByDoi = {
      status: "ok",
      message: {
        DOI: "10.5678/xyz",
        title: ["Crossref Journal Title"],
        author: [{ given: "Ada", family: "Lovelace" }],
        "container-title": ["Crossref Journal"],
        published: { "date-parts": [[2021, 1, 1]] },
        URL: "https://doi.org/10.5678/xyz",
      },
    };
    const openalexByDoi = {
      id: "https://openalex.org/W9",
      doi: "https://doi.org/10.5678/xyz",
      title: "OpenAlex Title",
      publication_year: 2021,
      cited_by_count: 7,
      authorships: [],
      open_access: { oa_url: "https://oa.example/full.pdf" },
    };
    const { calls } = stubFetch([
      [/export\.arxiv\.org\/api\/query/, arxivXml],
      [/api\.crossref\.org\/works\/10\.5678/, crossrefByDoi],
      [/api\.openalex\.org\/works\/https:\/\/doi\.org\/10\.5678/, openalexByDoi],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, { data: [] }],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "2005.11401" });
    const paper = result.structuredContent!.paper;

    expect(paper.title).toBe("Crossref Journal Title");
    expect(paper.authors).toEqual(["Ada Lovelace"]);
    expect(paper.year).toBe(2021);
    expect(paper.venue).toBe("Crossref Journal");
    expect(paper.doi).toBe("10.5678/xyz");
    expect(paper.pdfUrl).toBe("https://oa.example/full.pdf");
    expect(paper.arxivId).toBe("2005.11401");
    expect(paper.providers).toEqual(["crossref", "openalex", "arxiv"]);
    expect(result.structuredContent!.errors).toEqual([
      { provider: "semantic-scholar", message: "no papers returned" },
    ]);
    expect(calls.some((url) => url.includes("query.bibliographic"))).toBe(false);
    expect(calls.some((url) => url.includes("api.openalex.org/works?"))).toBe(false);
  });

  it("falls back to Semantic Scholar's DOI when the arXiv record has none", async () => {
    const arxivXml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>http://arxiv.org/abs/2005.11401v1</id><title>arXiv Title</title></entry>
</feed>`;
    const crossrefByDoi = {
      status: "ok",
      message: { DOI: "10.5678/xyz", title: ["Crossref Journal Title"], author: [] },
    };
    const { calls } = stubFetch([
      [/export\.arxiv\.org\/api\/query/, arxivXml],
      [/api\.crossref\.org\/works\/10\.5678/, crossrefByDoi],
      [/api\.openalex\.org\/works\/https:\/\/doi\.org\/10\.5678/, { results: [] }],
      [
        /api\.semanticscholar\.org\/graph\/v1\/paper\//,
        {
          ...s2Paper,
          externalIds: { DOI: "10.5678/xyz", ArXiv: "2005.11401v2" },
        },
      ],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "2005.11401" });

    expect(result.structuredContent!.paper.title).toBe("Crossref Journal Title");
    expect(calls.some((url) => url.includes("api.crossref.org/works/10.5678%2Fxyz"))).toBe(true);
  });

  it("keeps the arXiv record and reports skipped DOI lookups when no DOI is found", async () => {
    const arxivXml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>http://arxiv.org/abs/2005.11402v1</id><title>arXiv Only</title></entry>
</feed>`;
    const { calls } = stubFetch([
      [/export\.arxiv\.org\/api\/query/, arxivXml],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, { data: [] }],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "2005.11402" });

    expect(result.structuredContent!.paper.arxivId).toBe("2005.11402");
    expect(result.structuredContent!.errors).toEqual([
      { provider: "semantic-scholar", message: "no papers returned" },
      {
        provider: "crossref",
        message: "no DOI in arXiv or Semantic Scholar response; skipped DOI-based lookup",
      },
      {
        provider: "openalex",
        message: "no DOI in arXiv or Semantic Scholar response; skipped DOI-based lookup",
      },
    ]);
    expect(calls).toHaveLength(2);
  });

  it("falls back to Semantic Scholar for the PDF when OpenAlex has no open-access URL", async () => {
    const noOa = { ...openalexWork, open_access: { oa_url: null } };
    stubFetch([
      ...crossrefRoutes,
      [/api\.openalex\.org\/works\//, { results: [noOa] }],
      ...s2Routes,
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "10.1234/abc" });

    expect(result.structuredContent!.paper.pdfUrl).toBe("https://s2.example/full.pdf");
  });

  it("preserves GARUDA detail behaviour inside the merged record", async () => {
    const { calls } = stubFetch([
      [/garuda\.kemdiktisaintek\.go\.id\/documents\/detail\//, garudaHtml],
    ]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://garuda.kemdiktisaintek.go.id/documents/detail/3371289",
    });
    const paper = result.structuredContent!.paper;

    // The DOI triggers enrichment, but providers with no record must not erase GARUDA fields.
    expect(calls.some((url) => url.includes("api.crossref.org/works/10.1234"))).toBe(true);
    expect(paper.title).toBe("EFEKTIFITAS PLIOMETRIK PUSH UP");
    expect(paper.authors).toEqual(["Ganesa P.D. Kurniawan", "Ahmad Syakib"]);
    expect(paper.venue).toBe("Jurnal Fisioterapi Vol 2 No 1 (2022)");
    expect(paper.year).toBe(2022);
    expect(paper.doi).toBe("10.1234/abc");
    expect(paper.pdfUrl).toBe("http://download.example/pdf");
    expect(paper.abstract).toContain("Plyometrics");
    expect(paper.providers).toContain("garuda");
    expect(Value.Check(paperDetailTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("does not resolve a DOI-less GARUDA article by title search", async () => {
    const noDoiHtml = garudaHtml.replace(/<a href="#">DOI: 10\.1234\/abc<\/a>/, "");
    const { calls } = stubFetch([
      [/garuda\.kemdiktisaintek\.go\.id\/documents\/detail\//, noDoiHtml],
      ...crossrefRoutes,
      ...openalexRoutes,
      ...s2Routes,
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "3371289" });
    const paper = result.structuredContent!.paper;

    expect(calls).toHaveLength(1);
    expect(paper.doi).toBeUndefined();
    expect(paper.title).toBe("EFEKTIFITAS PLIOMETRIK PUSH UP");
    expect(paper.providers).toEqual(["garuda"]);
    expect(Value.Check(paperDetailTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("resolves a generic URL through a citation_doi meta tag", async () => {
    const landing = `<html><head>
      <meta name="citation_doi" content="10.1234/abc" />
    </head><body>Article page</body></html>`;
    stubFetch([
      [/example\.com\/paper/, landing],
      ...crossrefRoutes,
      ...openalexRoutes,
      ...s2Routes,
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "https://example.com/paper" });

    expect(result.structuredContent!.paper.doi).toBe("10.1234/abc");
  });

  it("fails clearly for an unidentifiable id without any lookup", async () => {
    const { mock } = stubFetch([]);

    const result = await paperDetailTool.execute("call-1", { id: "just some words" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("just some words");
    expect(result.structuredContent).toBeUndefined();
    expect(mock).not.toHaveBeenCalled();
  });

  it("is registered as paper_detail, and garuda_detail is gone", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "paper_detail")).toBe(paperDetailTool);
    expect(registered.some((tool) => tool.name === "garuda_detail")).toBe(false);
  });

  it("rejects a mismatched DOI instead of returning a different paper", async () => {
    const wrongCrossref = {
      status: "ok",
      message: {
        DOI: "10.9999/wrong",
        title: ["Wrong Title"],
        author: [{ given: "Wrong", family: "Author" }],
        URL: "https://doi.org/10.9999/wrong",
      },
    };
    const wrongOpenalex = {
      id: "https://openalex.org/W9",
      doi: "https://doi.org/10.9999/wrong",
      title: "Wrong Title",
      publication_year: 2021,
      cited_by_count: 1,
      authorships: [],
    };
    const wrongS2 = { ...s2Paper, externalIds: { DOI: "10.9999/wrong" } };
    stubFetch([
      [/api\.crossref\.org\/works\//, wrongCrossref],
      [/api\.openalex\.org\/works\//, wrongOpenalex],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, wrongS2],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "10.1234/abc" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = result.content[0].text;
    for (const provider of ["crossref", "openalex", "semantic-scholar"]) {
      expect(text).toContain(provider);
    }
    expect(text).toContain("no record matching DOI 10.1234/abc");
  });

  it("rejects a mismatched arXiv ID instead of returning a different paper", async () => {
    const arxivXml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>http://arxiv.org/abs/2005.99999v1</id><title>Wrong arXiv paper</title></entry>
</feed>`;
    const wrongS2 = {
      ...s2Paper,
      externalIds: { ArXiv: "2005.99999v1" },
    };
    stubFetch([
      [/export\.arxiv\.org\/api\/query/, arxivXml],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, wrongS2],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "2005.11401" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = result.content[0].text;
    expect(text).toContain("arxiv");
    expect(text).toContain("semantic-scholar");
    expect(text).toContain("no record matching arXiv 2005.11401");
  });

  it("accepts legacy arXiv ids with their archive category", async () => {
    const arxivXml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>http://arxiv.org/abs/cs/0701001v2</id><title>Legacy arXiv paper</title></entry>
</feed>`;
    stubFetch([
      [/export\.arxiv\.org\/api\/query/, arxivXml],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, { data: [] }],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "cs/0701001v2" });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.paper.arxivId).toBe("cs/0701001");
    expect(result.structuredContent!.paper.title).toBe("Legacy arXiv paper");
  });

  it("resolves an IEEE document URL from the embedded metadata blob", async () => {
    const metadata = {
      articleTitle: "Deep Learning for Indonesian Text Classification",
      authors: [{ preferredName: "Budi Santoso" }, { preferredName: "Siti Rahmawati" }, {}],
      publicationTitle: "IEEE Access",
      publicationYear: 2023,
      doi: "10.1109/ACCESS.2023.10123456",
      abstract: 'We evaluate {models} for "Indonesian" text classification.',
      articleNumber: "10123456",
    };
    const page = `<html><head><script>xplGlobal.document.metadata = ${JSON.stringify(metadata)};</script></head></html>`;
    stubFetch([[/ieeexplore\.ieee\.org\/document\/10123456/, page]]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://ieeexplore.ieee.org/document/10123456",
    });
    const paper = result.structuredContent!.paper;

    expect(result.isError).not.toBe(true);
    expect(paper.title).toBe("Deep Learning for Indonesian Text Classification");
    expect(paper.authors).toEqual(["Budi Santoso", "Siti Rahmawati"]);
    expect(paper.venue).toBe("IEEE Access");
    expect(paper.year).toBe(2023);
    expect(paper.doi).toBe("10.1109/ACCESS.2023.10123456");
    expect(paper.abstract).toBe('We evaluate {models} for "Indonesian" text classification.');
    expect(paper.url).toBe("https://ieeexplore.ieee.org/document/10123456");
    expect(paper.providers).toContain("ieee");
    expect(Value.Check(paperDetailTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("resolves a bare IEEE article number given as ieee:<number>", async () => {
    const metadata = {
      articleTitle: "IEEE Prefix Title",
      authors: ["Jane Doe"],
      publicationTitle: "IEEE Access",
      publicationYear: 2024,
      doi: "10.1109/ACCESS.2024.7654321",
      abstract: "Abstract via prefixed article number.",
      articleNumber: "7654321",
    };
    const { calls } = stubFetch([
      [
        /ieeexplore\.ieee\.org\/document\/7654321/,
        `<script>xplGlobal.document.metadata = ${JSON.stringify(metadata)};</script>`,
      ],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "ieee:7654321" });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.paper.title).toBe("IEEE Prefix Title");
    expect(result.structuredContent!.paper.abstract).toBe("Abstract via prefixed article number.");
    expect(result.structuredContent!.paper.providers).toContain("ieee");
    expect(calls[0]).toContain("ieeexplore.ieee.org/document/7654321");
  });

  it("fails with an IEEE-named error when the page has no metadata blob", async () => {
    stubFetch([[/ieeexplore\.ieee\.org\/document\//, "<html><body>changed page</body></html>"]]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://ieeexplore.ieee.org/document/10123456",
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(result.content[0].text).toContain("Could not resolve IEEE article 10123456:");
    expect(result.content[0].text).toContain("xplGlobal.document.metadata");
  });

  it("fails with an IEEE-named error for a truncated metadata blob", async () => {
    const page = `<script>xplGlobal.document.metadata = {"articleTitle": "T", "abstract": "unclosed`;
    stubFetch([[/ieeexplore\.ieee\.org\/document\//, page]]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://ieeexplore.ieee.org/document/10123456",
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(result.content[0].text).toContain("IEEE");
  });

  it("fails with an IEEE-named error when metadata has no usable title", async () => {
    for (const metadata of [
      { abstract: "Only an abstract.", articleNumber: "10123456" },
      {
        articleTitle: { text: "Object title" },
        abstract: "An abstract.",
        articleNumber: "10123456",
      },
    ]) {
      stubFetch([
        [
          /ieeexplore\.ieee\.org\/document\//,
          `<script>xplGlobal.document.metadata = ${JSON.stringify(metadata)};</script>`,
        ],
      ]);
      const result = await paperDetailTool.execute("call-1", {
        id: "https://ieeexplore.ieee.org/document/10123456",
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result.content[0].text).toContain("IEEE");
    }
  });

  it("returns an IEEE paper without an abstract when metadata has a title but no abstract", async () => {
    stubFetch([
      [
        /ieeexplore\.ieee\.org\/document\//,
        `<script>xplGlobal.document.metadata = ${JSON.stringify({
          articleTitle: "Only a title.",
          publicationTitle: "IEEE Access",
          publicationYear: 2022,
          articleNumber: "10123456",
        })};</script>`,
      ],
    ]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://ieeexplore.ieee.org/document/10123456",
    });

    expect(result.isError).not.toBe(true);
    const paper = result.structuredContent!.paper;
    expect(paper.title).toBe("Only a title.");
    expect(paper.abstract).toBeUndefined();
    expect(paper.providers).toContain("ieee");
  });

  it("guards IEEE metadata field types before mapping them", async () => {
    stubFetch([
      [
        /ieeexplore\.ieee\.org\/document\//,
        `<script>xplGlobal.document.metadata = ${JSON.stringify({
          articleTitle: "Guarded Title",
          abstract: "Guarded abstract.",
          authors: [{ name: "Jane Doe" }, { preferredName: { nested: true } }, 42],
          publicationYear: true,
          publicationTitle: { name: "Object Venue" },
          doi: { value: "10.1109/OBJECT" },
          articleNumber: "10123456",
        })};</script>`,
      ],
    ]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://ieeexplore.ieee.org/document/10123456",
    });

    expect(result.isError).not.toBe(true);
    const paper = result.structuredContent!.paper;
    expect(paper.authors).toEqual(["Jane Doe"]);
    expect(paper.year).toBeUndefined();
    expect(paper.venue).toBeUndefined();
    expect(paper.doi).toBeUndefined();
    expect(JSON.stringify(paper)).not.toContain("[object Object]");
  });

  it("enriches an IEEE paper by DOI while keeping the IEEE record selected", async () => {
    const ieeeAbstract =
      "The IEEE page abstract is deliberately the longest abstract in this fan-out so the longest-abstract merge rule keeps it.";
    const metadata = {
      articleTitle: "IEEE Page Title",
      authors: [{ preferredName: "IEEE Author" }],
      publicationTitle: "IEEE Access",
      publicationYear: 2023,
      doi: "10.1109/ACCESS.2023.10123456",
      abstract: ieeeAbstract,
      articleNumber: "10123456",
    };
    const { calls } = stubFetch([
      [
        /ieeexplore\.ieee\.org\/document\/10123456/,
        `<script>xplGlobal.document.metadata = ${JSON.stringify(metadata)};</script>`,
      ],
      [
        /api\.crossref\.org\/works\//,
        {
          message: {
            DOI: "10.1109/ACCESS.2023.10123456",
            title: ["Crossref Title"],
            "container-title": ["Crossref Journal"],
            published: { "date-parts": [[2020, 3, 1]] },
            abstract: "Short Crossref abstract.",
            URL: "https://doi.org/10.1109/ACCESS.2023.10123456",
          },
        },
      ],
      [
        /api\.openalex\.org\/works\//,
        {
          id: "https://openalex.org/W9",
          doi: "https://doi.org/10.1109/ACCESS.2023.10123456",
          title: "OpenAlex Title",
          publication_year: 2021,
          authorships: [],
          primary_location: { source: { display_name: "OpenAlex Journal" } },
        },
      ],
      [
        /api\.semanticscholar\.org\/graph\/v1\/paper\//,
        {
          paperId: "s2-ieee",
          title: "S2 Title",
          abstract: "Short S2 abstract.",
          externalIds: { DOI: "10.1109/ACCESS.2023.10123456" },
          url: "https://www.semanticscholar.org/paper/s2-ieee",
        },
      ],
    ]);

    const result = await paperDetailTool.execute("call-1", {
      id: "https://ieeexplore.ieee.org/document/10123456",
    });

    expect(result.isError).not.toBe(true);
    const paper = result.structuredContent!.paper;
    expect(calls.some((url) => url.includes("api.crossref.org"))).toBe(true);
    expect(calls.some((url) => url.includes("api.openalex.org"))).toBe(true);
    expect(calls.some((url) => url.includes("semanticscholar.org"))).toBe(true);
    expect(paper.providers).toContain("ieee");
    // Actual mergePapers behaviour: Crossref (priority 0) supplies the title,
    // while IEEE stays the selected record and its longest abstract wins.
    expect(paper.title).toBe("Crossref Title");
    expect(paper.abstract).toBe(ieeeAbstract);
    expect(paper.authors).toEqual(["IEEE Author"]);
  });

  it("describes the IEEE prefix form explicitly", () => {
    const ieeeForm = "`ieee:<articleNumber>`";
    expect(paperDetailTool.description).toContain(ieeeForm);
    expect(paperDetailTool.description).toContain("ieeexplore.ieee.org/document/<articleNumber>");
    expect(paperDetailTool.promptSnippet).toContain(ieeeForm);
    expect(
      (paperDetailTool.parameters.properties.id as unknown as { description: string }).description,
    ).toContain(ieeeForm);
  });

  it("reports every provider outcome when all lookups are empty", async () => {
    stubFetch([
      [/api\.crossref\.org\/works\//, { message: { items: [] } }],
      [/api\.openalex\.org\/works\//, { results: [] }],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, { data: [] }],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "10.1234/abc" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = result.content[0].text;
    for (const provider of ["crossref", "openalex", "semantic-scholar"]) {
      expect(text).toContain(provider);
    }
    expect(text).toContain("no papers returned");
  });

  it("keeps partial enrichment when one provider returns the requested DOI", async () => {
    const wrongOpenalex = {
      id: "https://openalex.org/W9",
      doi: "https://doi.org/10.9999/wrong",
      // Same title as the correct record: a mismatched provider must not be
      // merged into it just because the title key matches.
      title: "Crossref Title",
      publication_year: 2021,
      cited_by_count: 1,
      authorships: [],
    };
    stubFetch([
      [/api\.crossref\.org\/works\//, crossrefWork],
      [/api\.openalex\.org\/works\//, wrongOpenalex],
      [/api\.semanticscholar\.org\/graph\/v1\/paper\//, { data: [] }],
    ]);

    const result = await paperDetailTool.execute("call-1", { id: "10.1234/abc" });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.paper.doi).toBe("10.1234/abc");
    expect(result.structuredContent!.paper.providers).toEqual(["crossref"]);
    expect(result.structuredContent!.paper.citationCount).toBeUndefined();
    expect(result.structuredContent!.errors).toEqual([
      { provider: "openalex", message: "returned no record matching DOI 10.1234/abc" },
      { provider: "semantic-scholar", message: "no papers returned" },
    ]);
  });
});
