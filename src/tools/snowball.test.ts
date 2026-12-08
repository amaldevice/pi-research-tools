import { Value } from "typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";
import registerExtension from "../index.js";
import { snowballTool } from "./snowball.js";

const DOI = "10.1145/3368089.3409742";

const crossrefWork = {
  status: "ok",
  "message-type": "work",
  message: {
    DOI,
    title: ["Cost measures matter for mutation testing study validity"],
    author: [
      { given: "Giovani", family: "Guizzo" },
      { given: "Federica", family: "Sarro" },
    ],
    "container-title": ["Proceedings of the 28th ACM Joint Meeting on ESEC/FSE"],
    published: { "date-parts": [[2020, 11, 8]] },
    "references-count": 3,
    reference: [
      {
        key: "r1",
        DOI: "10.1109/VACE.2017.3",
        "article-title": "A DOI-bearing reference",
        author: "Doe J.",
        year: 2017,
      },
      {
        key: "r2",
        unstructured:
          "P. Ammann , M. E. Delamaro , and J. Ofutt . 2014 . Establishing Theoretical Minimal Sets of Mutants.",
      },
      {
        key: "r3",
        "article-title": "Another cited work",
        "journal-title": "Some Journal",
        year: "2019",
      },
    ],
  },
};

const openalexSeed = { id: "https://openalex.org/W3104355406", doi: `https://doi.org/${DOI}` };

const openalexCitations = {
  results: [
    {
      id: "https://openalex.org/W3120235480",
      doi: "https://doi.org/10.1016/j.jss.2021.110905",
      title: "Fast and accurate incremental feedback for students' software tests",
      publication_year: 2021,
      cited_by_count: 4,
      authorships: [{ author: { display_name: "Alice Example" } }],
    },
    {
      id: "https://openalex.org/W3034622442",
      doi: "https://doi.org/10.1109/tse.2020.3002496",
      title: "Sentinel: A Hyper-Heuristic for the Generation of Mutant Reduction Strategies",
      publication_year: 2020,
      cited_by_count: 2,
      authorships: [],
    },
  ],
};

/** Route by URL so one stub can serve the seed lookup and both edges. */
function stubFetch(
  overrides: {
    crossref?: (url: URL) => { body?: unknown; status?: number; throw?: string };
    openalexSeed?: (url: URL) => { body?: unknown; status?: number; throw?: string };
    openalexCitations?: (url: URL) => { body?: unknown; status?: number; throw?: string };
  } = {},
) {
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    let response: { body?: unknown; status?: number; throw?: string };
    if (url.hostname === "api.crossref.org") {
      response = overrides.crossref?.(url) ?? { body: crossrefWork };
    } else if (url.pathname.includes(`/works/https://doi.org/`)) {
      response = overrides.openalexSeed?.(url) ?? { body: openalexSeed };
    } else {
      response = overrides.openalexCitations?.(url) ?? { body: openalexCitations };
    }
    if (response.throw) throw new Error(response.throw);
    return new Response(JSON.stringify(response.body ?? {}), {
      status: response.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("snowball tool", () => {
  it("resolves the seed from Crossref and returns a schema-valid payload", async () => {
    const fetchMock = stubFetch();

    const result = await snowballTool.execute("call-1", { id: DOI });

    expect(result.isError).toBe(false);
    expect(Value.Check(snowballTool.outputSchema, result.structuredContent!)).toBe(true);
    const payload = result.structuredContent!;
    expect(payload.seed).toEqual({
      title: "Cost measures matter for mutation testing study validity",
      url: `https://doi.org/${DOI}`,
      doi: DOI,
      authors: ["Giovani Guizzo", "Federica Sarro"],
      venue: "Proceedings of the 28th ACM Joint Meeting on ESEC/FSE",
      year: 2020,
      providers: ["crossref"],
    });

    const urls = fetchMock.mock.calls.map((call) => new URL(String(call[0])));
    expect(urls[0].origin + urls[0].pathname).toBe(
      `https://api.crossref.org/works/${encodeURIComponent(DOI)}`,
    );
    expect(urls[1].origin + urls[1].pathname).toBe(
      `https://api.openalex.org/works/https://doi.org/${DOI}`,
    );
  });

  it("maps Crossref references (including DOI-less ones) and OpenAlex citations", async () => {
    const fetchMock = stubFetch();

    const result = await snowballTool.execute("call-1", { id: DOI });
    const payload = result.structuredContent!;

    expect(Value.Check(snowballTool.outputSchema, payload)).toBe(true);
    expect(payload.references).toEqual([
      {
        title: "A DOI-bearing reference",
        url: "https://doi.org/10.1109/VACE.2017.3",
        doi: "10.1109/VACE.2017.3",
        authors: ["Doe J."],
        year: 2017,
        providers: ["crossref"],
      },
      {
        title:
          "P. Ammann , M. E. Delamaro , and J. Ofutt . 2014 . Establishing Theoretical Minimal Sets of Mutants.",
        url: "",
        authors: [],
        providers: ["crossref"],
      },
      {
        title: "Another cited work",
        url: "",
        authors: [],
        venue: "Some Journal",
        year: 2019,
        providers: ["crossref"],
      },
    ]);
    expect(payload.references.filter((paper) => !paper.doi)).toHaveLength(2);

    expect(payload.citations).toEqual([
      {
        title: "Fast and accurate incremental feedback for students' software tests",
        url: "https://doi.org/10.1016/j.jss.2021.110905",
        doi: "10.1016/j.jss.2021.110905",
        authors: ["Alice Example"],
        year: 2021,
        citationCount: 4,
        providers: ["openalex"],
      },
      {
        title: "Sentinel: A Hyper-Heuristic for the Generation of Mutant Reduction Strategies",
        url: "https://doi.org/10.1109/tse.2020.3002496",
        doi: "10.1109/tse.2020.3002496",
        authors: [],
        year: 2020,
        citationCount: 2,
        providers: ["openalex"],
      },
    ]);

    const urls = fetchMock.mock.calls.map((call) => new URL(String(call[0])));
    expect(urls[2].origin + urls[2].pathname).toBe("https://api.openalex.org/works");
    expect(urls[2].searchParams.get("filter")).toBe("cites:W3104355406");
    expect(urls[2].searchParams.get("per_page")).toBe("10");
    expect(payload.errors).toEqual([]);
  });

  it("limits the walk to the requested direction", async () => {
    const backwardFetch = stubFetch();
    const backward = await snowballTool.execute("call-1", { id: DOI, direction: "backward" });
    expect(backwardFetch).toHaveBeenCalledTimes(1);
    expect(backward.structuredContent!.references).toHaveLength(3);
    expect(backward.structuredContent!.citations).toEqual([]);
    expect(Value.Check(snowballTool.outputSchema, backward.structuredContent!)).toBe(true);
    vi.unstubAllGlobals();

    const forwardFetch = stubFetch();
    const forward = await snowballTool.execute("call-2", { id: DOI, direction: "forward" });
    expect(forwardFetch).toHaveBeenCalledTimes(3);
    expect(forward.structuredContent!.references).toEqual([]);
    expect(forward.structuredContent!.citations).toHaveLength(2);
    expect(Value.Check(snowballTool.outputSchema, forward.structuredContent!)).toBe(true);
    vi.unstubAllGlobals();

    const bothFetch = stubFetch();
    const both = await snowballTool.execute("call-3", { id: DOI, direction: "both" });
    expect(bothFetch).toHaveBeenCalledTimes(3);
    expect(both.structuredContent!.references).toHaveLength(3);
    expect(both.structuredContent!.citations).toHaveLength(2);
  });

  it("renders the DOI gap and both sides of the walk", async () => {
    stubFetch();

    const result = await snowballTool.execute("call-1", { id: DOI });
    const text = result.content[0].text;

    expect(text).toContain("References: 1/3 carry a DOI");
    expect(text).toContain("Backward references (Crossref)");
    expect(text).toContain("Forward citations (OpenAlex)");
    expect(text).toContain("### 1. A DOI-bearing reference");
    expect(text).toContain(
      "### 1. Fast and accurate incremental feedback for students' software tests",
    );
    expect(text).toContain("URL: https://doi.org/10.1109/VACE.2017.3");
  });

  it("fails clearly when the seed cannot be resolved", async () => {
    stubFetch({ crossref: () => ({ status: 404 }) });

    const result = await snowballTool.execute("call-1", { id: "10.1234/nope" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("10.1234/nope");
    expect(result.content[0].text).toContain("404");
    expect(result.structuredContent!).toBeUndefined();
  });

  it("accepts a prefixed DOI and sends configured provider credentials", async () => {
    vi.stubEnv("CROSSREF_MAILTO", "research@example.org");
    vi.stubEnv("OPENALEX_API_KEY", "oa-test-key");
    const fetchMock = stubFetch();

    await snowballTool.execute("call-1", { id: `https://doi.org/${DOI}` });

    const urls = fetchMock.mock.calls.map((call) => new URL(String(call[0])));
    expect(urls[0].origin + urls[0].pathname).toBe(
      `https://api.crossref.org/works/${encodeURIComponent(DOI)}`,
    );
    expect(urls[0].searchParams.get("mailto")).toBe("research@example.org");
    expect(urls[1].searchParams.get("api_key")).toBe("oa-test-key");
    expect(urls[2].searchParams.get("api_key")).toBe("oa-test-key");
  });

  it("uses numResults per direction", async () => {
    const fetchMock = stubFetch();

    const result = await snowballTool.execute("call-1", { id: DOI, numResults: 1 });

    expect(result.structuredContent!.references).toHaveLength(1);
    expect(result.structuredContent!.citations).toHaveLength(1);
    expect(new URL(String(fetchMock.mock.calls[2][0])).searchParams.get("per_page")).toBe("1");
    expect(Value.Check(snowballTool.outputSchema, result.structuredContent!)).toBe(true);
  });

  it("collects OpenAlex failures in errors without throwing", async () => {
    stubFetch({ openalexSeed: () => ({ throw: "OpenAlex offline" }) });

    const result = await snowballTool.execute("call-1", { id: DOI });

    expect(result.isError).toBe(false);
    expect(result.structuredContent!.errors).toEqual([
      { provider: "openalex", message: "OpenAlex offline" },
    ]);
    expect(result.structuredContent!.citations).toEqual([]);
    expect(result.structuredContent!.references).toHaveLength(3);
    expect(Value.Check(snowballTool.outputSchema, result.structuredContent!)).toBe(true);
    expect(result.content[0].text).toContain("Error: [openalex] OpenAlex offline");
    vi.unstubAllGlobals();

    stubFetch({ openalexCitations: () => ({ status: 503 }) });
    const httpFailure = await snowballTool.execute("call-2", { id: DOI });
    expect(httpFailure.structuredContent!.errors).toEqual([
      { provider: "openalex", message: "OpenAlex 503" },
    ]);
    expect(httpFailure.structuredContent!.references).toHaveLength(3);
  });

  it("is registered by the extension", () => {
    const registered: string[] = [];
    registerExtension({
      registerTool: (tool: { name: string }) => registered.push(tool.name),
    } as never);

    expect(registered).toContain("snowball");
  });
});
