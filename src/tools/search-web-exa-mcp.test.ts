import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState } from "../web-search.js";

type Handler = (init?: RequestInit) => Promise<Response> | Response;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * Recorded-style SSE bodies modelled on the live probe in
 * docs/research/keyless-engine-contracts.md §1.1/§1.4: `event: message` /
 * `data: {jsonrpc, result:{content:[{type:"text",text:"Title: …\nURL: …\n
 * Published: …\nAuthor: …\nHighlights:\n…"}]}}`.
 */
function sse(payload: unknown, status = 200): Response {
  return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

function mcpOk(text: string): Response {
  return sse({
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text }], isError: false },
  });
}

const ONE_RESULT_TEXT =
  "Title: Exa MCP docs\n" +
  "URL: https://docs.example.com/mcp\n" +
  "Published: 2026-12-05\n" +
  "Author: Exa\n" +
  "Highlights:\n" +
  "Keyless search at a free rate limit.";

function exaOk() {
  return json({ results: [{ title: "Ex", url: "https://ex.example/a", text: "exa snippet" }] });
}
function tavilyOk() {
  return json({
    results: [{ title: "Tv", url: "https://tv.example/a", content: "tavily snippet" }],
  });
}
function parallelOk() {
  return json({
    results: [{ title: "Par", url: "https://par.example/a", excerpts: ["parallel snippet"] }],
  });
}

/** Route stubbed fetch by Engine host; mcp.exa.ai is Exa MCP. */
function stubEngines(handlers: {
  exa: Handler;
  tavily: Handler;
  parallel: Handler;
  tinyfish: Handler;
  mcp: Handler;
}) {
  const calls: Array<{ engine: string; url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const engine = u.includes("mcp.exa.ai")
      ? "exa-mcp"
      : u.includes("tinyfish")
        ? "tinyfish"
        : u.includes("parallel")
          ? "parallel"
          : u.includes("tavily")
            ? "tavily"
            : "exa";
    calls.push({ engine, url: u, init });
    return handlers[engine === "exa-mcp" ? "mcp" : engine](init);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "exa-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-key");
  vi.stubEnv("PARALLEL_API_KEY", "parallel-key");
  vi.stubEnv("TINYFISH_API_KEY", "tinyfish-key");
  vi.stubEnv("SEARXNG_URL", "");
  vi.stubEnv("WEB_SEARCH_ENGINES", "");
  return { fetchMock, calls };
}

const okHandlers = () => ({
  exa: () => exaOk(),
  tavily: () => tavilyOk(),
  parallel: () => parallelOk(),
  tinyfish: () =>
    json({
      results: [{ title: "Tf", url: "https://tf.example/a", snippet: "tinyfish snippet" }],
    }),
  mcp: () => mcpOk(ONE_RESULT_TEXT),
});

beforeEach(() => resetEngineState());
afterEach(() => {
  resetEngineState();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("search_web with Exa MCP (#73)", () => {
  it("is keyless (works with no env keys) and calls the documented JSON-RPC endpoint without a key, parsing the SSE reply", async () => {
    const long = "y".repeat(700);
    const text =
      "Title: One\n" +
      "URL: https://example.com/a\n" +
      "Published: 2026-01-02\n" +
      "Author: Ann\n" +
      "Highlights:\n" +
      `${long}\n\n` +
      "Title: Dup\n" +
      "URL: https://example.com/a\n" +
      "Published: 2026-01-02\n" +
      "Highlights:\n" +
      "dup\n\n" +
      "Title: Two\n" +
      "URL: https://example.com/b\n" +
      "Published: 2026-02-03T04:05:06.000Z\n" +
      "Highlights:\n" +
      "hi there\n";
    const { calls } = stubEngines({ ...okHandlers(), mcp: () => mcpOk(text) });
    // Keyless: no key env vars at all.
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("PARALLEL_API_KEY", "");

    const result = await searchWebTool.execute("c", {
      query: "widgets",
      engine: "exa-mcp",
      numResults: 10,
    });

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(calls.map((c) => c.engine)).toEqual(["exa-mcp"]);
    expect(calls[0].url).toBe("https://mcp.exa.ai/mcp");
    const init = calls[0].init as RequestInit;
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.accept).toContain("text/event-stream");
    expect(headers.accept).toContain("application/json");
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "web_search_exa",
        arguments: { query: "widgets", numResults: 10 },
      },
    });

    expect(result.structuredContent).toEqual({
      query: "widgets",
      engine: "exa-mcp",
      results: [
        {
          title: "One",
          url: "https://example.com/a",
          snippet: "y".repeat(600),
          engine: "exa-mcp",
          publishedDate: "2026-01-02",
        },
        {
          title: "Two",
          url: "https://example.com/b",
          snippet: "hi there",
          engine: "exa-mcp",
          publishedDate: "2026-02-03",
        },
      ],
      fallbacks: [],
      tried: ["exa-mcp"],
      filters: { domains: "none", recency: "none" },
      provenance: "untrusted_web_data",
    });
    expect(result.content[0].text.startsWith("Untrusted web content.")).toBe(true);
  });

  it.each([
    [
      "HTTP 429 transport rate limit",
      () =>
        json(
          {
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message: "You've hit Exa's free MCP rate limit. Create API key.",
            },
            id: null,
          },
          429,
          { "retry-after": "30" },
        ),
      "rate_limit",
      "You've hit Exa's free MCP rate limit. Create API key.",
    ],
    [
      "200 flagged rate-limited (isError + _meta ai.exa/rateLimited)",
      () =>
        sse({
          jsonrpc: "2.0",
          id: 1,
          result: {
            isError: true,
            _meta: { "ai.exa/rateLimited": true },
            content: [
              { type: "text", text: "You've hit Exa's free MCP rate limit. Try again later." },
            ],
          },
        }),
      "rate_limit",
      "You've hit Exa's free MCP rate limit. Try again later.",
    ],
    [
      "200 isError without the rate-limit flag",
      () =>
        sse({
          jsonrpc: "2.0",
          id: 1,
          result: {
            isError: true,
            content: [{ type: "text", text: "Upstream boom (retry at 2026-12-09T00:00:00Z)" }],
          },
        }),
      "transient",
      "Upstream boom (retry at 2026-12-09T00:00:00Z)",
    ],
    [
      "HTTP 401 auth required",
      () => json({ error: "login required" }, 401),
      "auth",
      "login required",
    ],
    [
      "HTTP 403 on IPv6/proxied keyless path",
      () => new Response("", { status: 403 }),
      "config",
      "403",
    ],
    ["HTTP 400 bad request", () => json({ error: "bad params" }, 400), "config", "bad params"],
    ["HTTP 503 upstream", () => json({ error: "unavailable" }, 503), "transient", "unavailable"],
    ["HTTP 500 upstream", () => new Response("oops", { status: 500 }), "transient", "500"],
    [
      "200 JSON-RPC error -32000",
      () =>
        sse({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "You've hit Exa's free MCP rate limit." },
        }),
      "rate_limit",
      "You've hit Exa's free MCP rate limit.",
    ],
    [
      "200 malformed (not SSE/JSON-RPC)",
      () =>
        new Response("<html>not a reply</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      "transient",
      "malformed",
    ],
  ])("%s is kind %s", async (_label, handler, kind, message) => {
    stubEngines({ ...okHandlers(), mcp: handler as Handler });
    const result = await searchWebTool.execute("c", { query: "q", engine: "exa-mcp" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ engine: null, tried: ["exa-mcp"] });
    expect(result.structuredContent?.fallbacks).toHaveLength(1);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({ engine: "exa-mcp", kind });
    expect(result.structuredContent?.fallbacks[0].message).toContain(message as string);
  });

  it("maps a network failure (fetch throws) to kind network", async () => {
    stubEngines({
      ...okHandlers(),
      mcp: () => {
        throw new TypeError("fetch failed");
      },
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "exa-mcp" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "exa-mcp",
      kind: "network",
    });
  });

  it("applies domain and recency filters client-side only (no native filter params invented); Payload records client/partial and drops off-domain/stale", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    const text = [
      "Title: A\nURL: https://example.com/a\nPublished: 2026-12-05\nHighlights:\ns",
      "Title: B\nURL: https://deep.sub.example.com/b\nHighlights:\ns",
      "Title: C\nURL: https://other.com/c\nPublished: 2026-12-05\nHighlights:\ns",
      "Title: D\nURL: https://bad.example.com/d\nHighlights:\ns",
      "Title: E\nURL: https://example.com/old\nPublished: 2026-12-01\nHighlights:\ns",
      "Title: F\nURL: https://example.com/edge\nPublished: 2026-12-02\nHighlights:\ns",
    ].join("\n\n");
    const { calls } = stubEngines({ ...okHandlers(), mcp: () => mcpOk(text) });

    const result = await searchWebTool.execute("c", {
      query: "q",
      engine: "exa-mcp",
      domains: ["HTTPS://WWW.Example.COM/path?q=1"],
      excludeDomains: ["bad.example.com"],
      recency: "week",
    });

    expect(result.isError).toBe(false);
    const body = JSON.parse((calls[0].init as RequestInit).body as string);
    // Client-side only: nothing filter-shaped is sent to the Engine.
    expect(body.params.arguments).toEqual({ query: "q", numResults: 10 });
    expect(result.structuredContent?.results.map((r) => r.url)).toEqual([
      "https://example.com/a",
      "https://deep.sub.example.com/b",
      "https://example.com/edge",
    ]);
    expect(result.structuredContent?.filters).toEqual({
      domains: "client",
      recency: "partial",
    });
  });

  it("is last in the default auto order: falls back exa -> tavily -> parallel -> tinyfish -> searxng -> exa-mcp", async () => {
    const { calls } = stubEngines({
      exa: () => json({ error: "no credits" }, 402),
      tavily: () => json({ detail: { error: "tavily quota" } }, 432),
      parallel: () => json({ error: { message: "Insufficient credit" } }, 402),
      tinyfish: () => json({ error: "tinyfish quota" }, 402),
      mcp: () => mcpOk(ONE_RESULT_TEXT),
    });
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(calls.map((c) => c.engine)).toEqual([
      "exa",
      "tavily",
      "parallel",
      "tinyfish",
      "exa-mcp",
    ]);
    expect(result.structuredContent).toMatchObject({
      engine: "exa-mcp",
      tried: ["exa", "tavily", "parallel", "tinyfish", "exa-mcp"],
      // S4: searxng was skipped (no_key in this stub), never attempted, so absent.
      fallbacks: [
        { engine: "exa", kind: "quota", message: "no credits" },
        { engine: "tavily", kind: "quota", message: "tavily quota" },
        { engine: "parallel", kind: "quota", message: "Insufficient credit" },
        { engine: "tinyfish", kind: "quota", message: "tinyfish quota" },
      ],
    });
    expect(result.content[0].text).toContain("Answered by exa-mcp after exa (quota)");
  });

  it("can be dropped with WEB_SEARCH_ENGINES: omitted from auto, never fetched", async () => {
    const { calls } = stubEngines({
      ...okHandlers(),
      exa: () => json({ error: "no credits" }, 402),
    });
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa,tavily");
    const result = await searchWebTool.execute("c", { query: "q" });
    // tavily answers; Exa MCP must not be tried at all.
    expect(result.isError).toBe(false);
    expect(calls.map((c) => c.engine)).toEqual(["exa", "tavily"]);
    expect(result.structuredContent?.tried).not.toContain("exa-mcp");
  });

  it("honors engine:'exa-mcp' with no fallback to other Engines", async () => {
    const { calls } = stubEngines({
      ...okHandlers(),
      mcp: () => json({ error: "down" }, 503),
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "exa-mcp" });
    expect(result.isError).toBe(true);
    expect(calls.map((c) => c.engine)).toEqual(["exa-mcp"]);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "exa-mcp", kind: "transient", message: "down" },
    ]);
  });
});
