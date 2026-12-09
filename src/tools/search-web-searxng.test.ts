import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState } from "../web-search.js";

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function searxngOk(
  results: unknown[] = [
    {
      title: "Sx",
      url: "https://sx.example/a",
      content: "searxng snippet",
      publishedDate: "2026-12-05",
    },
  ],
  extra: Record<string, unknown> = {},
) {
  return json({ query: "q", results, unresponsive_engines: [], ...extra });
}
/** Route stubbed fetch: SearXNG host is whatever SEARXNG_URL points at; Exa/Tavily by api host. */
function stubEngines(searxng: Handler) {
  const calls: Array<{ engine: string; url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const engine = u.includes("api.exa.ai")
      ? "exa"
      : u.includes("api.tavily.com")
        ? "tavily"
        : u.includes("api.parallel.ai")
          ? "parallel"
          : "searxng";
    calls.push({ engine, url: u, init });
    if (engine === "exa") return json({ error: "no credits" }, 402);
    if (engine === "tavily") return json({ detail: { error: "tavily quota" } }, 432);
    if (engine === "parallel") return json({ error: { message: "no credit" } }, 402);
    return searxng(u, init);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "exa-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-key");
  vi.stubEnv("PARALLEL_API_KEY", "parallel-key");
  // TinyFish (#71) sits before SearXNG in `auto`; leaving it keyless keeps
  // these SearXNG tests focused (its no-key Fallback is asserted in auto).
  vi.stubEnv("TINYFISH_API_KEY", "");
  vi.stubEnv("SEARXNG_URL", "https://searx.example/");
  vi.stubEnv("WEB_SEARCH_ENGINES", "");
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

describe("search_web with SearXNG (#72)", () => {
  it("SEARXNG_URL makes it ready; GETs /search?format=json, maps content/publishedDate, dedups, cuts snippet at 600", async () => {
    const long = "x".repeat(700);
    const { calls } = stubEngines(() =>
      searxngOk([
        {
          title: "One",
          url: "https://example.com/a",
          content: long,
          publishedDate: "2026-01-02T03:04:05Z",
        },
        { title: "Dup", url: "https://example.com/a", content: "dup" },
        {
          title: "Two",
          url: "https://example.com/b",
          content: "hi there",
          publishedDate: "2026-02-03",
        },
        { url: "https://example.com/c", content: "no title/date" },
      ]),
    );

    const result = await searchWebTool.execute("c", {
      query: "widgets",
      engine: "searxng",
      numResults: 10,
    });

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(calls.map((c) => c.engine)).toEqual(["searxng"]);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe("https://searx.example/search");
    expect(url.searchParams.get("q")).toBe("widgets");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.has("time_range")).toBe(false);
    expect(calls[0].init?.method).toBeUndefined(); // fetch default GET

    expect(result.structuredContent?.results).toEqual([
      {
        title: "One",
        url: "https://example.com/a",
        snippet: "x".repeat(600),
        engine: "searxng",
        publishedDate: "2026-01-02",
      },
      {
        title: "Two",
        url: "https://example.com/b",
        snippet: "hi there",
        engine: "searxng",
        publishedDate: "2026-02-03",
      },
      {
        title: "https://example.com/c",
        url: "https://example.com/c",
        snippet: "no title/date",
        engine: "searxng",
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      engine: "searxng",
      tried: ["searxng"],
      fallbacks: [],
      filters: { domains: "none", recency: "none" },
    });
    expect(result.content[0].text.startsWith("Untrusted web content.")).toBe(true);
  });

  it.each([
    ["https://example.com/searxng/", "https://example.com/searxng/search"],
    ["https://example.com/searxng", "https://example.com/searxng/search"],
    ["https://example.com/searxng/search", "https://example.com/searxng/search"],
    ["https://example.com/searxng/search/", "https://example.com/searxng/search"],
    ["http://localhost:8080", "http://localhost:8080/search"],
    ["  https://searx.example/  ", "https://searx.example/search"],
  ])("accepts SEARXNG_URL %s -> %s", async (raw, expectedBase) => {
    const { calls } = stubEngines(() => searxngOk());
    vi.stubEnv("SEARXNG_URL", raw);
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.isError).toBe(false);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(expectedBase);
    expect(url.searchParams.get("format")).toBe("json");
  });

  it.each([
    "not a url",
    "ftp://example.com",
    "https://user:pass@example.com",
    "https://example.com/?q=1",
    "https://example.com/#frag",
    "//example.com/no-scheme",
  ])(
    "rejects unusable SEARXNG_URL %s as config naming the variable, no fetch, then disabled_for_session",
    async (raw) => {
      const { fetchMock } = stubEngines(() => searxngOk());
      vi.stubEnv("SEARXNG_URL", raw);
      const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
      expect(result.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.structuredContent?.fallbacks).toHaveLength(1);
      expect(result.structuredContent?.fallbacks[0]).toMatchObject({
        engine: "searxng",
        kind: "config",
      });
      expect(result.structuredContent?.fallbacks[0].message).toContain("SEARXNG_URL");
      expect(result.content[0].text).toContain("SEARXNG_URL");

      // config disables the Engine for the session: a second named call is refused without fetch.
      const second = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(second.isError).toBe(true);
      expect(second.structuredContent?.fallbacks[0]).toMatchObject({
        engine: "searxng",
        kind: "config",
      });
      expect(second.structuredContent?.fallbacks[0].message).toContain("disabled_for_session");
    },
  );

  it("refuses when SEARXNG_URL is unset, naming the variable, with no fetch", async () => {
    const { fetchMock } = stubEngines(() => searxngOk());
    vi.stubEnv("SEARXNG_URL", "");
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("SEARXNG_URL");
    expect(result.structuredContent?.fallbacks[0].message).toContain("SEARXNG_URL");
  });

  it.each([
    [403, "config"],
    [429, "rate_limit"],
    [400, "config"],
    [500, "transient"],
    [502, "transient"],
    [503, "transient"],
    [504, "transient"],
  ])("maps SearXNG HTTP %s to kind %s", async (status, kind) => {
    stubEngines(() => new Response("oops", { status }));
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ engine: null, tried: ["searxng"] });
    expect(result.structuredContent?.fallbacks).toHaveLength(1);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({ engine: "searxng", kind });
    if (status === 403) {
      expect(result.structuredContent?.fallbacks[0].message).toMatch(/403/);
      expect(result.structuredContent?.fallbacks[0].message).toMatch(/json/i);
    }
  });

  it("a 200 HTML gate where JSON was requested is blocked (text/html content-type)", async () => {
    stubEngines(
      () =>
        new Response("<html><title>Verifying your browser…</title></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "searxng",
      kind: "blocked",
    });
  });

  it("a 200 with a non-JSON body is blocked even under a JSON content-type", async () => {
    stubEngines(
      () =>
        new Response("<html>gate</html>", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "searxng",
      kind: "blocked",
    });
  });

  it("200 empty results plus unresponsive_engines is transient naming the Engine; empty alone is an empty success", async () => {
    stubEngines(() =>
      searxngOk([], { unresponsive_engines: [["bing", "Suspended: too many requests"]] }),
    );
    const failed = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "searxng",
      kind: "transient",
    });
    expect(failed.structuredContent?.fallbacks[0].message).toContain("bing");

    resetEngineState();
    stubEngines(() => searxngOk([], { unresponsive_engines: [] }));
    const ok = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(ok.isError).toBe(false);
    expect(ok.structuredContent).toMatchObject({ engine: "searxng", results: [], fallbacks: [] });
  });

  it("200 JSON without a results array is a malformed transient, like the other Engines", async () => {
    stubEngines(() => json({ query: "q" }));
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "searxng",
      kind: "transient",
    });
  });

  it("maps a fetch throw to network", async () => {
    stubEngines(() => {
      throw new TypeError("fetch failed");
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "searxng",
      kind: "network",
    });
  });

  it("recency week widens natively to month and reports partial; the client still drops dated results outside the true week window, keeps undated, and applies domains client-side", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    const { calls } = stubEngines(() =>
      searxngOk([
        { title: "A", url: "https://example.com/a", content: "s", publishedDate: "2026-12-05" },
        { title: "B", url: "https://deep.sub.example.com/b", content: "s" },
        { title: "C", url: "https://other.com/c", content: "s", publishedDate: "2026-12-05" },
        { title: "D", url: "https://bad.example.com/d", content: "s" },
        // Within the widened month window but before the true week cutoff (2026-12-02): dropped client-side.
        { title: "E", url: "https://example.com/old", content: "s", publishedDate: "2026-11-20" },
        { title: "F", url: "https://example.com/edge", content: "s", publishedDate: "2026-12-02" },
      ]),
    );

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "searxng",
      domains: ["example.com"],
      excludeDomains: ["bad.example.com"],
      recency: "week",
    });

    expect(result.isError).toBe(false);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("time_range")).toBe("month");
    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://example.com/a",
      "https://deep.sub.example.com/b",
      "https://example.com/edge",
    ]);
    expect(result.structuredContent?.filters).toEqual({ domains: "client", recency: "partial" });
  });

  it("recency day/month/year map natively (day shown) and report native", async () => {
    const { calls } = stubEngines(() => searxngOk());
    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "searxng",
      recency: "day",
    });
    expect(new URL(calls[0].url).searchParams.get("time_range")).toBe("day");
    expect(result.structuredContent?.filters).toEqual({ domains: "none", recency: "native" });
  });

  it("sits after TinyFish (and before Exa MCP) in the default order: auto falls back ... -> parallel -> searxng", async () => {
    const { calls } = stubEngines(() => searxngOk());
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(calls.map((c) => c.engine)).toEqual(["exa", "tavily", "parallel", "searxng"]);
    expect(result.structuredContent).toMatchObject({
      engine: "searxng",
      tried: ["exa", "tavily", "parallel", "searxng"],
      // S4: tinyfish was skipped (no_key in this stub), never attempted, so absent.
      fallbacks: [
        { engine: "exa", kind: "quota", message: "no credits" },
        { engine: "tavily", kind: "quota", message: "tavily quota" },
        { engine: "parallel", kind: "quota", message: "no credit" },
      ],
    });
    expect(result.content[0].text).toContain("Answered by searxng after exa (quota)");
  });

  it("honors engine:'searxng' with no fallback to other Engines", async () => {
    const { calls } = stubEngines(() => new Response("", { status: 403 }));
    const result = await searchWebTool.execute("c", { query: "q", engine: "searxng" });
    expect(result.isError).toBe(true);
    expect(calls.map((c) => c.engine)).toEqual(["searxng"]);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "searxng",
      kind: "config",
    });
  });
});
