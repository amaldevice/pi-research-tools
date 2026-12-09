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

function exaResult(url: string, extra: Record<string, unknown> = {}) {
  return { title: url, url, text: "snippet", ...extra };
}
function tavilyResult(url: string, extra: Record<string, unknown> = {}) {
  return { title: url, url, content: "snippet", ...extra };
}

function stubEngines(handlers: { exa: Handler; tavily: Handler }) {
  const calls: Array<{ engine: string; body: Record<string, any> }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const engine = String(url).includes("tavily") ? "tavily" : "exa";
    calls.push({ engine, body: JSON.parse((init?.body as string) ?? "{}") });
    return handlers[engine](init);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "exa-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-key");
  vi.stubEnv("PARALLEL_API_KEY", "");
  vi.stubEnv("TINYFISH_API_KEY", "");
  // #73 adds keyless Exa MCP last; keep these #67 tests scoped via the order env var.
  vi.stubEnv("WEB_SEARCH_ENGINES", "exa,tavily,parallel");
  return { fetchMock, calls };
}

beforeEach(() => {
  resetEngineState();
  vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
});
afterEach(() => {
  resetEngineState();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("search_web filters (#67)", () => {
  it("Exa receives normalized domains/excludeDomains and an absolute recency bound natively; filters re-applied client-side", async () => {
    const { calls } = stubEngines({
      exa: () =>
        json({
          results: [
            exaResult("https://example.com/a", { publishedDate: "2026-12-05" }),
            exaResult("https://deep.sub.example.com/b"), // undated: kept
            exaResult("https://other.com/c", { publishedDate: "2026-12-05" }), // off-domain: dropped
            exaResult("https://bad.example.com/d"), // excluded subdomain: dropped
            exaResult("https://example.com/old", { publishedDate: "2026-12-01" }), // before week cutoff 2026-12-02: dropped
            exaResult("https://example.com/edge", { publishedDate: "2026-12-02" }), // on cutoff: kept
          ],
        }),
      tavily: () => json({ results: [] }),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "exa",
      domains: ["HTTPS://WWW.Example.COM/path?q=1", "www.Sub.Example.org/"],
      excludeDomains: ["https://bad.example.com/x"],
      recency: "week",
    });

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(calls[0].body.includeDomains).toEqual(["example.com", "sub.example.org"]);
    expect(calls[0].body.excludeDomains).toEqual(["bad.example.com"]);
    expect(calls[0].body.startPublishedDate).toBe("2026-12-02T00:00:00.000Z");

    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://example.com/a",
      "https://deep.sub.example.com/b",
      "https://example.com/edge",
    ]);
    expect(result.structuredContent?.filters).toEqual({ domains: "native", recency: "native" });
  });

  it("Tavily receives include_domains/exclude_domains and the native time_range window; off-domain and stale results are dropped client-side", async () => {
    const { calls } = stubEngines({
      exa: () => json({ results: [] }),
      tavily: () =>
        json({
          results: [
            tavilyResult("https://news.example.com/a", { published_date: "2026-11-20" }),
            tavilyResult("https://news.example.com/undated"),
            tavilyResult("https://elsewhere.example.net/b", { published_date: "2026-12-01" }),
            tavilyResult("https://news.example.com/stale", { published_date: "2026-11-01" }),
          ],
        }),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "tavily",
      domains: ["news.example.com"],
      excludeDomains: ["spam.example.com"],
      recency: "month",
    });

    expect(result.isError).toBe(false);
    expect(calls[0].body.include_domains).toEqual(["news.example.com"]);
    expect(calls[0].body.exclude_domains).toEqual(["spam.example.com"]);
    expect(calls[0].body.time_range).toBe("month");
    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://news.example.com/a",
      "https://news.example.com/undated",
    ]);
    expect(result.structuredContent?.filters).toEqual({ domains: "native", recency: "native" });
  });

  it("a domain matches its host and subdomains only, not lookalike hosts", async () => {
    stubEngines({
      exa: () =>
        json({
          results: [
            exaResult("https://example.com/a"),
            exaResult("https://www.example.com/b"),
            exaResult("https://deep.sub.example.com/c"),
            exaResult("https://evilexample.com/d"),
            exaResult("https://example.com.evil.com/e"),
          ],
        }),
      tavily: () => json({ results: [] }),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "exa",
      domains: ["example.com"],
    });

    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://example.com/a",
      "https://www.example.com/b",
      "https://deep.sub.example.com/c",
    ]);
  });

  it("post-filter empty counts as an empty answer: the chain moves on to the next Engine", async () => {
    const { calls } = stubEngines({
      exa: () => json({ results: [exaResult("https://off.example.net/a")] }),
      tavily: () => json({ results: [tavilyResult("https://example.com/a")] }),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      domains: ["example.com"],
    });

    expect(result.isError).toBe(false);
    expect(calls.map((c) => c.engine)).toEqual(["exa", "tavily"]);
    expect(result.structuredContent).toMatchObject({
      engine: "tavily",
      tried: ["exa", "tavily"],
      fallbacks: [],
      filters: { domains: "native", recency: "none" },
    });
    expect(result.structuredContent?.results.map((r) => r.url)).toEqual(["https://example.com/a"]);
  });

  it("all post-filter empty succeeds with an empty list answered by the last empty Engine", async () => {
    stubEngines({
      exa: () => json({ results: [exaResult("https://off.example.net/a")] }),
      tavily: () => json({ results: [tavilyResult("https://off.example.net/b")] }),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      domains: ["example.com"],
      recency: "day",
    });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      engine: "tavily",
      results: [],
      tried: ["exa", "tavily"],
      filters: { domains: "native", recency: "native" },
    });
  });

  it("without filters, no native filter fields are sent and filters record none/none", async () => {
    const { calls } = stubEngines({
      exa: () => json({ results: [exaResult("https://any.example/a")] }),
      tavily: () => json({ results: [] }),
    });

    const result = await searchWebTool.execute("c", { query: "q", engine: "exa" });

    expect(calls[0].body).not.toHaveProperty("includeDomains");
    expect(calls[0].body).not.toHaveProperty("excludeDomains");
    expect(calls[0].body).not.toHaveProperty("startPublishedDate");
    expect(result.structuredContent?.filters).toEqual({ domains: "none", recency: "none" });
  });

  it("excludeDomains alone is enforced client-side even when the Engine returns the excluded host", async () => {
    const { calls } = stubEngines({
      exa: () =>
        json({
          results: [
            exaResult("https://bad.example.com/a"),
            exaResult("https://good.example.com/b"),
          ],
        }),
      tavily: () => json({ results: [] }),
    });

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "exa",
      excludeDomains: ["bad.example.com"],
    });

    expect(calls[0].body.excludeDomains).toEqual(["bad.example.com"]);
    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://good.example.com/b",
    ]);
    expect(result.structuredContent?.filters).toEqual({ domains: "native", recency: "none" });
  });
});
