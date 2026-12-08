import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { academicSearchTool } from "./tools/academic-search.js";
import { arxivSearch, resetArxivThrottle } from "./providers/arxiv.js";
import { resolvePaperDetail } from "./tools/paper-detail.js";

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
const ieeeJson = readFileSync(
  new URL("./providers/fixtures/ieee-search.json", import.meta.url),
  "utf8",
);

// Captured before fake timers replace process.hrtime, so it measures real elapsed time.
const realHrtimeBigInt = process.hrtime.bigint.bind(process.hrtime);
const realElapsedMs = (since: bigint): number => Number(realHrtimeBigInt() - since) / 1e6;

const EMPTY_ARXIV_XML =
  '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>';
const NEVER: () => Promise<Response> = () => new Promise<Response>(() => {});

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

/** Route by host so every provider can be failed or stalled independently. */
function stubProviders(overrides: FetchOverrides = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    if (url.includes("api.crossref.org")) {
      return overrides.crossref
        ? overrides.crossref()
        : Promise.resolve(new Response(crossrefJson));
    }
    if (url.includes("export.arxiv.org")) {
      return overrides.arxiv ? overrides.arxiv() : Promise.resolve(new Response(arxivXml));
    }
    if (url.includes("api.openalex.org")) {
      return overrides.openalex
        ? overrides.openalex()
        : Promise.resolve(new Response(openalexJson));
    }
    if (url.includes("api.semanticscholar.org")) {
      return overrides.semanticScholar
        ? overrides.semanticScholar()
        : Promise.resolve(new Response(s2Json));
    }
    if (url.includes("garuda.kemdiktisaintek.go.id")) {
      return overrides.garuda ? overrides.garuda() : Promise.resolve(new Response(garudaHtml));
    }
    if (url.includes("ieeexplore.ieee.org")) {
      return overrides.ieee
        ? overrides.ieee()
        : Promise.resolve(jsonResponse(JSON.parse(ieeeJson)));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  resetArxivThrottle();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("arXiv throttle", () => {
  it("sends the first request immediately", async () => {
    vi.useFakeTimers();
    const fetchMock = stubProviders();

    const pending = arxivSearch("rag", {});
    await vi.advanceTimersByTimeAsync(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pending;
  });

  it("waits out the remaining three-second window rather than failing, without real waiting", async () => {
    vi.useFakeTimers();
    const fetchMock = stubProviders();
    const realStart = realHrtimeBigInt();

    const first = arxivSearch("rag", {});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second search starts one second after the first; it must wait the remaining two seconds.
    await vi.advanceTimersByTimeAsync(999);
    const second = arxivSearch("rag", {});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1998);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await Promise.all([first, second]);

    expect(realElapsedMs(realStart)).toBeLessThan(500);
  });

  it("reserves a slot for an arXiv detail lookup as well as a search", async () => {
    vi.useFakeTimers();
    const feed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry><id>http://arxiv.org/abs/2005.11401v1</id><title>Detail Paper</title>
      <summary>Summary.</summary></entry></feed>`;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("export.arxiv.org")) return new Response(feed);
      return jsonResponse({ data: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const arxivCalls = () =>
      fetchMock.mock.calls.filter((call) => String(call[0]).includes("export.arxiv.org")).length;
    const realStart = realHrtimeBigInt();

    const first = resolvePaperDetail("2005.11401");
    await vi.advanceTimersByTimeAsync(1);
    expect(arxivCalls()).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    const second = resolvePaperDetail("2005.11401");
    await vi.advanceTimersByTimeAsync(1);
    expect(arxivCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1998);
    expect(arxivCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(arxivCalls()).toBe(2);
    await Promise.all([first, second]);

    expect(realElapsedMs(realStart)).toBeLessThan(500);
  });
});

describe("tiered timeouts", () => {
  it("reports a stalled documented API as a 6000ms timeout", async () => {
    vi.useFakeTimers();
    stubProviders({ semanticScholar: NEVER });

    const pending = academicSearchTool.execute("call-1", { query: "rag" });
    await vi.advanceTimersByTimeAsync(5999);

    const result = await vi.advanceTimersByTimeAsync(1).then(() => pending);
    expect(result.structuredContent.errors).toEqual([
      { provider: "semantic-scholar", message: "timeout after 6000ms" },
    ]);
    expect(result.content[0].text).toContain("Error: [semantic-scholar] timeout after 6000ms");
    expect(result.isError).toBe(false);
  });

  it("reports stalled GARUDA and IEEE as 2500ms timeouts", async () => {
    vi.useFakeTimers();
    stubProviders({ garuda: NEVER, ieee: NEVER });

    const pending = academicSearchTool.execute("call-1", { query: "rag" });
    await vi.advanceTimersByTimeAsync(2499);

    const result = await vi.advanceTimersByTimeAsync(1).then(() => pending);
    expect(result.structuredContent.errors).toEqual([
      { provider: "garuda", message: "timeout after 2500ms" },
      { provider: "ieee", message: "timeout after 2500ms" },
    ]);
    expect(result.isError).toBe(false);
  });
});

describe("retry policy", () => {
  it("retries Crossref and OpenAlex exactly once after a one-second backoff", async () => {
    vi.useFakeTimers();
    const fetchMock = stubProviders({
      crossref: async () => {
        throw new Error("Crossref offline");
      },
      openalex: async () => {
        throw new Error("OpenAlex offline");
      },
    });

    const pending = academicSearchTool.execute("call-1", { query: "rag" });
    await vi.advanceTimersByTimeAsync(1);
    const attempts = () =>
      fetchMock.mock.calls
        .map((call) => new URL(String(call[0])))
        .filter((url) => url.host === "api.crossref.org" || url.host === "api.openalex.org").length;
    expect(attempts()).toBe(2);

    await vi.advanceTimersByTimeAsync(500);
    expect(attempts()).toBe(2);
    await vi.advanceTimersByTimeAsync(600);
    expect(attempts()).toBe(4);

    await vi.advanceTimersByTimeAsync(2000);
    expect(attempts()).toBe(4);
    await pending;
  });

  it("never retries arXiv, Semantic Scholar, GARUDA or IEEE", async () => {
    vi.useFakeTimers();
    const fetchMock = stubProviders({
      arxiv: async () => {
        throw new Error("arXiv offline");
      },
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
      garuda: async () => {
        throw new Error("GARUDA offline");
      },
      ieee: async () => {
        throw new Error("IEEE offline");
      },
    });

    const pending = academicSearchTool.execute("call-1", { query: "rag" });
    await vi.advanceTimersByTimeAsync(1500);
    await pending;

    const hosts = fetchMock.mock.calls.map((call) => new URL(String(call[0])).host);
    expect(hosts.filter((host) => host === "export.arxiv.org")).toHaveLength(1);
    expect(hosts.filter((host) => host === "api.semanticscholar.org")).toHaveLength(1);
    expect(hosts.filter((host) => host === "garuda.kemdiktisaintek.go.id")).toHaveLength(1);
    expect(hosts.filter((host) => host === "ieeexplore.ieee.org")).toHaveLength(1);
  });
});

describe("graded isError", () => {
  it("sets isError when fewer than half the providers succeed and fewer than three papers are found", async () => {
    stubProviders({
      crossref: () =>
        Promise.resolve(
          jsonResponse({
            message: {
              items: [
                {
                  DOI: "10.1000/one",
                  title: ["Only Paper"],
                  author: [],
                },
              ],
            },
          }),
        ),
      openalex: async () => {
        throw new Error("OpenAlex offline");
      },
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
      arxiv: () => Promise.resolve(new Response(EMPTY_ARXIV_XML)),
      garuda: async () => {
        throw new Error("GARUDA offline");
      },
      ieee: async () => {
        throw new Error("IEEE offline");
      },
    });

    vi.useFakeTimers();
    const pending = academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });
    const result = await vi.advanceTimersByTimeAsync(2000).then(() => pending);

    expect(result.structuredContent.results).toHaveLength(1);
    expect(result.isError).toBe(true);
  });

  it("keeps isError false with a warning when at least half the providers succeed", async () => {
    stubProviders({
      crossref: async () => {
        throw new Error("Crossref offline");
      },
      openalex: async () => {
        throw new Error("OpenAlex offline");
      },
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
    });

    vi.useFakeTimers();
    const pending = academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });
    const result = await vi.advanceTimersByTimeAsync(2000).then(() => pending);

    expect(result.structuredContent.errors).toHaveLength(3);
    expect(result.structuredContent.results.length).toBeGreaterThan(0);
    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain("Warning:");
    expect(result.content[0].text).toContain("Error: [crossref] Crossref offline");
  });

  it("keeps isError false when fewer than half succeed but three or more papers are found", async () => {
    stubProviders({
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
      arxiv: async () => {
        throw new Error("arXiv offline");
      },
      garuda: async () => {
        throw new Error("GARUDA offline");
      },
      ieee: async () => {
        throw new Error("IEEE offline");
      },
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });

    expect(result.structuredContent.results.length).toBeGreaterThanOrEqual(3);
    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain("Warning:");
  });

  it("throws instead of returning an empty payload when every provider fails", async () => {
    stubProviders({
      crossref: async () => {
        throw new Error("Crossref offline");
      },
      openalex: async () => {
        throw new Error("OpenAlex offline");
      },
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
      arxiv: async () => {
        throw new Error("arXiv offline");
      },
      garuda: async () => {
        throw new Error("GARUDA offline");
      },
      ieee: async () => {
        throw new Error("IEEE offline");
      },
    });

    vi.useFakeTimers();
    const pending = academicSearchTool.execute("call-1", { query: "rag" });
    const assertion = expect(pending).rejects.toThrow(/all 6 providers failed/);
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
  });

  it("counts a 200-with-empty-results provider as a failure when grading isError", async () => {
    stubProviders({
      crossref: () =>
        Promise.resolve(
          jsonResponse({
            message: {
              items: [
                {
                  DOI: "10.1000/one",
                  title: ["Only Paper"],
                  author: [],
                },
              ],
            },
          }),
        ),
      openalex: async () => {
        throw new Error("OpenAlex offline");
      },
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
      arxiv: () => Promise.resolve(new Response(EMPTY_ARXIV_XML)),
      garuda: () => Promise.resolve(new Response("<html></html>")),
      ieee: () => Promise.resolve(jsonResponse({ records: [] })),
    });

    const result = await academicSearchTool.execute("call-1", { query: "rag" });

    expect(result.structuredContent.providers).toEqual(["crossref"]);
    expect(result.structuredContent.results).toHaveLength(1);
    expect(result.structuredContent.errors).toEqual([
      { provider: "openalex", message: "OpenAlex offline" },
      { provider: "semantic-scholar", message: "S2 offline" },
      { provider: "arxiv", message: "no papers returned" },
      { provider: "garuda", message: "no papers returned" },
      { provider: "ieee", message: "no papers returned" },
    ]);
    expect(result.isError).toBe(true);
  });

  it("throws when every provider answers 200 but none returns a paper", async () => {
    stubProviders({
      crossref: () => Promise.resolve(jsonResponse({ message: { items: [] } })),
      openalex: () => Promise.resolve(jsonResponse({ results: [] })),
      semanticScholar: () => Promise.resolve(jsonResponse({ data: [] })),
      arxiv: () => Promise.resolve(new Response(EMPTY_ARXIV_XML)),
      garuda: () => Promise.resolve(new Response("<html></html>")),
      ieee: () => Promise.resolve(jsonResponse({ records: [] })),
    });

    await expect(academicSearchTool.execute("call-1", { query: "rag" })).rejects.toThrow(
      /all 6 providers failed/,
    );
  });
});

describe("single-provider grading (#29)", () => {
  const oneCrossrefPaper = () =>
    Promise.resolve(
      jsonResponse({
        message: {
          items: [
            {
              DOI: "10.1000/one",
              title: ["Only Paper"],
              author: [],
            },
          ],
        },
      }),
    );
  const twoCrossrefPapers = () =>
    Promise.resolve(
      jsonResponse({
        message: {
          items: [
            { DOI: "10.1000/one", title: ["Only Paper"], author: [] },
            { DOI: "10.1000/two", title: ["Second Paper"], author: [] },
          ],
        },
      }),
    );

  it("grades a selected provider returning one paper as success", async () => {
    stubProviders({ crossref: oneCrossrefPaper });

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "crossref",
    });

    expect(result.structuredContent.results).toHaveLength(1);
    expect(result.isError).toBe(false);
  });

  it("grades a selected provider returning two papers as success", async () => {
    stubProviders({ crossref: twoCrossrefPapers });

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 20,
      provider: "crossref",
    });

    expect(result.structuredContent.results).toHaveLength(2);
    expect(result.isError).toBe(false);
  });

  it("throws total failure when the selected provider returns no papers", async () => {
    stubProviders({
      crossref: () => Promise.resolve(jsonResponse({ message: { items: [] } })),
    });

    await expect(
      academicSearchTool.execute("call-1", {
        query: "rag",
        provider: "crossref",
      }),
    ).rejects.toThrow(/all 1 providers failed/);
  });

  it("keeps degraded grading for auto fan-out with one surviving provider under three papers", async () => {
    stubProviders({
      crossref: oneCrossrefPaper,
      openalex: async () => {
        throw new Error("OpenAlex offline");
      },
      semanticScholar: async () => {
        throw new Error("S2 offline");
      },
      arxiv: () => Promise.resolve(new Response(EMPTY_ARXIV_XML)),
      garuda: async () => {
        throw new Error("GARUDA offline");
      },
      ieee: async () => {
        throw new Error("IEEE offline");
      },
    });

    vi.useFakeTimers();
    const pending = academicSearchTool.execute("call-1", { query: "rag", numResults: 20 });
    const result = await vi.advanceTimersByTimeAsync(2000).then(() => pending);

    expect(result.structuredContent.results).toHaveLength(1);
    expect(result.isError).toBe(true);
  });
});
