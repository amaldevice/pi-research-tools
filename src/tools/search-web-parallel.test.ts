import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState } from "../web-search.js";

type Handler = (init?: RequestInit) => Promise<Response> | Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parallelOk(
  results: unknown[] = [
    {
      title: "Par",
      url: "https://par.example/a",
      publish_date: "2026-12-05",
      excerpts: ["parallel snippet"],
    },
  ],
) {
  return json({ search_id: "s1", results, warnings: [], usage: [] });
}
function exaOk(
  results: unknown[] = [{ title: "Ex", url: "https://ex.example/a", text: "exa snippet" }],
) {
  return json({ results });
}
function tavilyOk(
  results: unknown[] = [{ title: "Tv", url: "https://tv.example/a", content: "tavily snippet" }],
) {
  return json({ results });
}

/** Route stubbed fetch by Engine host; record calls. */
function stubEngines(handlers: { exa: Handler; tavily: Handler; parallel: Handler }) {
  const calls: Array<{ engine: string; url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const engine = u.includes("parallel") ? "parallel" : u.includes("tavily") ? "tavily" : "exa";
    calls.push({ engine, url: u, init });
    return handlers[engine](init);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "exa-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-key");
  vi.stubEnv("PARALLEL_API_KEY", "parallel-key");
  vi.stubEnv("TINYFISH_API_KEY", "");
  return { fetchMock, calls };
}

beforeEach(() => {
  resetEngineState();
});
afterEach(() => {
  resetEngineState();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("search_web with Parallel (#70)", () => {
  it("PARALLEL_API_KEY makes it ready; calls documented endpoint/request and maps to shared shape (600-char snippet, publishedDate, dedup)", async () => {
    const long = "x".repeat(700);
    const { calls } = stubEngines({
      exa: () => exaOk(),
      tavily: () => tavilyOk(),
      parallel: () =>
        parallelOk([
          {
            title: "One",
            url: "https://example.com/a",
            publish_date: "2026-01-02",
            excerpts: [long],
          },
          {
            title: "Dup",
            url: "https://example.com/a",
            publish_date: "2026-01-02",
            excerpts: ["dup"],
          },
          {
            title: "Two",
            url: "https://example.com/b",
            publish_date: "2026-02-03T00:00:00Z",
            excerpts: ["hi ", "there"],
          },
          { url: "https://example.com/c", excerpts: ["no title/date"] },
        ]),
    });

    const result = await searchWebTool.execute("c", {
      query: "widgets",
      engine: "parallel",
      numResults: 10,
    });

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(calls.map((c) => c.engine)).toEqual(["parallel"]);
    expect(calls[0].url).toBe("https://api.parallel.ai/v1/search");
    const init = calls[0].init as RequestInit;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("parallel-key");
    expect(JSON.parse(init.body as string)).toEqual({
      search_queries: ["widgets"],
      advanced_settings: { max_results: 10 },
    });

    expect(result.structuredContent).toEqual({
      query: "widgets",
      engine: "parallel",
      results: [
        {
          title: "One",
          url: "https://example.com/a",
          snippet: "x".repeat(600),
          engine: "parallel",
          publishedDate: "2026-01-02",
        },
        {
          title: "Two",
          url: "https://example.com/b",
          snippet: "hi there",
          engine: "parallel",
          publishedDate: "2026-02-03",
        },
        {
          title: "https://example.com/c",
          url: "https://example.com/c",
          snippet: "no title/date",
          engine: "parallel",
        },
      ],
      fallbacks: [],
      tried: ["parallel"],
      filters: { domains: "none", recency: "none" },
      provenance: "untrusted_web_data",
    });
    // No fallback occurred, so no Answered-by line: banner is first.
    expect(result.content[0].text.startsWith("Untrusted web content.")).toBe(true);
    expect(result.content[0].text).not.toContain("Answered by");
  });

  it.each([
    [401, "auth", { code: 16, message: "Invalid API key (C.1)" }, "Invalid API key (C.1)"],
    [
      402,
      "quota",
      { error: { message: "Insufficient credit in account", detail: {} } },
      "Insufficient credit in account",
    ],
    [429, "rate_limit", { error: { message: "Rate limited" } }, "Rate limited"],
    [
      408,
      "transient",
      { type: "error", error: { ref_id: "r1", message: "timed out" } },
      "timed out",
    ],
    [500, "transient", { error: { message: "server boom" } }, "server boom"],
    [502, "transient", { code: 500, message: "bad gateway" }, "bad gateway"],
    [
      503,
      "transient",
      { type: "error", error: { ref_id: "r2", message: "unavailable" } },
      "unavailable",
    ],
  ])(
    "maps Parallel %s to kind %s and parses documented error body",
    async (status, kind, body, message) => {
      stubEngines({
        exa: () => exaOk(),
        tavily: () => tavilyOk(),
        parallel: () => json(body, status as number),
      });
      const result = await searchWebTool.execute("c", { query: "q", engine: "parallel" });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ engine: null, tried: ["parallel"] });
      expect(result.structuredContent?.fallbacks).toEqual([{ engine: "parallel", kind, message }]);
    },
  );

  it("bare 429 (no body message) is rate_limit with a status fallback message", async () => {
    stubEngines({
      exa: () => exaOk(),
      tavily: () => tavilyOk(),
      parallel: () => new Response("", { status: 429 }),
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "parallel" });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "parallel",
      kind: "rate_limit",
    });
    expect(result.structuredContent?.fallbacks[0].message).toContain("429");
  });

  it("sends domains/exclude/recency natively inside advanced_settings.source_policy and records native filters; client re-apply drops off-domain/stale", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    const { calls } = stubEngines({
      exa: () => exaOk(),
      tavily: () => tavilyOk(),
      parallel: () =>
        parallelOk([
          { title: "A", url: "https://example.com/a", publish_date: "2026-12-05", excerpts: ["s"] },
          { title: "B", url: "https://deep.sub.example.com/b", excerpts: ["s"] },
          { title: "C", url: "https://other.com/c", publish_date: "2026-12-05", excerpts: ["s"] },
          { title: "D", url: "https://bad.example.com/d", excerpts: ["s"] },
          {
            title: "E",
            url: "https://example.com/old",
            publish_date: "2026-12-01",
            excerpts: ["s"],
          },
          {
            title: "F",
            url: "https://example.com/edge",
            publish_date: "2026-12-02",
            excerpts: ["s"],
          },
        ]),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "parallel",
      domains: ["HTTPS://WWW.Example.COM/path?q=1"],
      excludeDomains: ["bad.example.com"],
      recency: "week",
    });

    expect(result.isError).toBe(false);
    const body = JSON.parse((calls[0].init as RequestInit).body as string);
    expect(body.advanced_settings.source_policy).toEqual({
      include_domains: ["example.com"],
      exclude_domains: ["bad.example.com"],
      after_date: "2026-12-02",
    });
    // Native params must not leak to top level (API rejects them there with 422).
    expect(body).not.toHaveProperty("source_policy");
    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://example.com/a",
      "https://deep.sub.example.com/b",
      "https://example.com/edge",
    ]);
    expect(result.structuredContent?.filters).toEqual({ domains: "native", recency: "native" });
  });

  it("default order is after Tavily: auto falls back exa -> tavily -> parallel", async () => {
    const { calls } = stubEngines({
      exa: () => json({ error: "no credits", tag: "NO_MORE_CREDITS" }, 402),
      tavily: () => json({ detail: { error: "tavily quota" } }, 432),
      parallel: () => parallelOk(),
    });
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(calls.map((c) => c.engine)).toEqual(["exa", "tavily", "parallel"]);
    expect(result.structuredContent).toMatchObject({
      engine: "parallel",
      tried: ["exa", "tavily", "parallel"],
      fallbacks: [
        { engine: "exa", kind: "quota", message: "no credits" },
        { engine: "tavily", kind: "quota", message: "tavily quota" },
      ],
    });
    expect(result.content[0].text).toContain("Answered by parallel after exa (quota)");
  });

  it("honors engine:'parallel' with no fallback to other Engines", async () => {
    const { calls } = stubEngines({
      exa: () => exaOk(),
      tavily: () => tavilyOk(),
      parallel: () => json({ error: { message: "Insufficient credit" } }, 402),
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "parallel" });
    expect(result.isError).toBe(true);
    expect(calls.map((c) => c.engine)).toEqual(["parallel"]);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "parallel", kind: "quota", message: "Insufficient credit" },
    ]);
  });

  it("refuses without PARALLEL_API_KEY naming the variable, with no fetch", async () => {
    const { fetchMock } = stubEngines({
      exa: () => exaOk(),
      tavily: () => tavilyOk(),
      parallel: () => parallelOk(),
    });
    vi.stubEnv("PARALLEL_API_KEY", "");
    const result = await searchWebTool.execute("c", { query: "q", engine: "parallel" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("PARALLEL_API_KEY");
    expect(result.structuredContent).toMatchObject({ engine: null });
  });

  it("maps a network failure to kind network", async () => {
    stubEngines({
      exa: () => exaOk(),
      tavily: () => tavilyOk(),
      parallel: () => {
        throw new TypeError("fetch failed");
      },
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "parallel" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "parallel",
      kind: "network",
    });
  });
});
