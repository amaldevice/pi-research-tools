import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState } from "../web-search.js";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function errorBody(code: string, message: string, details?: unknown) {
  return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;

/** Stub fetch, TinyFish key set, the earlier keyed Engines keyless. */
function stubTinyfish(handler: Handler) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TINYFISH_API_KEY", "test-key");
  vi.stubEnv("EXA_API_KEY", "");
  vi.stubEnv("TAVILY_API_KEY", "");
  vi.stubEnv("PARALLEL_API_KEY", "");
  vi.stubEnv("WEB_SEARCH_ENGINES", "");
  return { fetchMock, calls };
}

const tinyfishResult = (url: string, extra: Record<string, unknown> = {}) => ({
  title: url,
  url,
  snippet: "snippet",
  ...extra,
});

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

describe("search_web with TinyFish (#71)", () => {
  it("issues the documented GET with X-API-Key, comma-separated domains and an after_date bound (never recency_minutes), and maps results", async () => {
    const { fetchMock, calls } = stubTinyfish(() =>
      json({
        query: "widgets",
        total_results: 3,
        page: 0,
        results: [
          tinyfishResult("https://example.com/a", {
            title: "One",
            snippet: "x".repeat(700),
            date: "2026-12-05",
            position: 1,
          }),
          tinyfishResult("https://example.com/a", { title: "Dup" }),
          tinyfishResult("https://other.com/off-domain", { date: "2026-12-05" }),
          tinyfishResult("https://bad.example.com/excluded"),
          tinyfishResult("https://example.com/stale", { date: "2026-11-01" }),
        ],
      }),
    );

    const result = await searchWebTool.execute("c", {
      query: "widgets",
      engine: "tinyfish",
      domains: ["https://WWW.Example.COM/path", "sub.example.org"],
      excludeDomains: ["bad.example.com"],
      recency: "week",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0].init?.method).toBe("GET");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe("test-key");
    const url = new URL(calls[0].url);
    expect(`${url.origin}${url.pathname.replace(/\/$/, "")}`).toBe(
      "https://api.search.tinyfish.ai",
    );
    expect(url.searchParams.get("query")).toBe("widgets");
    expect(url.searchParams.get("include_domains")).toBe("example.com,sub.example.org");
    expect(url.searchParams.get("exclude_domains")).toBe("bad.example.com");
    expect(url.searchParams.get("after_date")).toBe("2026-12-02");
    expect(url.searchParams.has("recency_minutes")).toBe(false);
    expect(url.searchParams.has("before_date")).toBe(false);

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.structuredContent).toMatchObject({
      engine: "tinyfish",
      tried: ["tinyfish"],
      fallbacks: [],
      filters: { domains: "native", recency: "native" },
    });
    expect(result.structuredContent?.results).toEqual([
      {
        title: "One",
        url: "https://example.com/a",
        snippet: "x".repeat(600),
        engine: "tinyfish",
        publishedDate: "2026-12-05",
      },
    ]);
  });

  it.each([
    [401, "auth"],
    [402, "quota"],
    [500, "transient"],
    [502, "transient"],
    [503, "transient"],
    [504, "transient"],
  ])("maps TinyFish %s to kind %s", async (status, kind) => {
    stubTinyfish(() => json(errorBody("SOME_CODE", "tinyfish boom"), status));

    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ engine: null, tried: ["tinyfish"] });
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "tinyfish", kind, message: "tinyfish boom" },
    ]);
  });

  it("maps a 429 with Retry-After to rate_limit", async () => {
    stubTinyfish(() =>
      json(
        errorBody("RATE_LIMIT_EXCEEDED", "slow down", {
          limit: 30,
          unit: "minute",
          window_seconds: 60,
        }),
        429,
        { "retry-after": "30" },
      ),
    );

    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "tinyfish", kind: "rate_limit", message: "slow down" },
    ]);
  });

  it("maps a 429 reporting the free allowance exhausted (no Retry-After) to quota", async () => {
    stubTinyfish(() =>
      json(
        errorBody("RATE_LIMIT_EXCEEDED", "daily free allowance used", {
          reason: "free_allowance_exhausted",
          window_seconds: 86400,
        }),
        429,
      ),
    );

    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "tinyfish", kind: "quota", message: "daily free allowance used" },
    ]);
  });

  it("collapses trailing-slash URL variants in one answer (S1)", async () => {
    stubTinyfish(() =>
      json({
        results: [
          tinyfishResult("https://example.com/a", { title: "One" }),
          tinyfishResult("https://example.com/a/", { title: "Dup" }),
        ],
      }),
    );
    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });
    expect(result.structuredContent?.results.map((r) => r.title)).toEqual(["One"]);
  });

  // Research basis (keyed-engine-contracts.md F3 row 2): the daily-allowance 429
  // carries details.window_seconds 86400 and NO Retry-After; the per-minute 429
  // carries window_seconds 60 WITH Retry-After. So window 86400 alone (no
  // Retry-After) is quota, but window 86400 WITH Retry-After is rate_limit (S5).
  it("maps a 429 with window_seconds 86400 and no Retry-After to quota (F3 daily row)", async () => {
    stubTinyfish(() =>
      json(errorBody("RATE_LIMIT_EXCEEDED", "daily window used", { window_seconds: 86400 }), 429),
    );
    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({ kind: "quota" });
  });

  it("maps a 429 with Retry-After to rate_limit even when window_seconds is 86400 (S5)", async () => {
    stubTinyfish(() =>
      json(errorBody("RATE_LIMIT_EXCEEDED", "slow down", { window_seconds: 86400 }), 429, {
        "retry-after": "30",
      }),
    );
    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({ kind: "rate_limit" });
  });

  it("maps any other bare 429 to rate_limit (spec #60)", async () => {
    stubTinyfish(() => json(errorBody("RATE_LIMIT_EXCEEDED", "upstream throttled"), 429));

    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });

    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "tinyfish",
      kind: "rate_limit",
    });
  });

  it("maps a fetch throw to network", async () => {
    stubTinyfish(async () => {
      throw new TypeError("fetch failed");
    });

    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "tinyfish",
      kind: "network",
    });
  });

  it("refuses a named tinyfish without TINYFISH_API_KEY and does not fetch", async () => {
    const { fetchMock } = stubTinyfish(() => json({ results: [] }));
    vi.stubEnv("TINYFISH_API_KEY", "");

    const result = await searchWebTool.execute("c", { query: "q", engine: "tinyfish" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("TINYFISH_API_KEY");
    expect(result.structuredContent).toMatchObject({ engine: null });
  });

  it("in auto, answers via tinyfish when the earlier keyed Engines are keyless", async () => {
    stubTinyfish(() =>
      json({ results: [tinyfishResult("https://example.com/a", { title: "One" })] }),
    );

    const result = await searchWebTool.execute("c", { query: "q" });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ engine: "tinyfish", tried: ["tinyfish"] });
    expect(result.structuredContent?.results[0].engine).toBe("tinyfish");
  });
});
