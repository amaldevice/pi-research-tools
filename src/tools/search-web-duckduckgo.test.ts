import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState } from "../web-search.js";

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;

/** Stub fetch; DuckDuckGo needs no key, so nothing to set. */
function stubDuckduckgo(handler: Handler) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "");
  vi.stubEnv("TAVILY_API_KEY", "");
  vi.stubEnv("PARALLEL_API_KEY", "");
  vi.stubEnv("TINYFISH_API_KEY", "");
  vi.stubEnv("WEB_SEARCH_ENGINES", "");
  return { fetchMock, calls };
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=UTF-8" } });
}

/** Recorded-shape results page: uddg redirect links, result__a / result__snippet markup. */
const RESULTS_PAGE = `<!DOCTYPE html><html><body>
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc123">One &amp; <b>Only</b></a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc123">${"s".repeat(700)}</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=zzz" class="result__a">Duplicate</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=zzz">dup snippet</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a href="https://other.example.org/b" class="result__a">Direct link</a></h2>
    <a class="result__snippet" href="https://other.example.org/b">other snippet</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbad.example.com%2Fexcluded&amp;rut=q">Excluded</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbad.example.com%2Fexcluded&amp;rut=q">excluded snippet</a>
  </div>
</div>
</body></html>`;

/** Recorded-shape anomaly challenge page (research 3.2: div.anomaly-modal, anomaly.js form). */
const ANOMALY_PAGE = `<!DOCTYPE html><html><body>
<div class="anomaly-modal"><div class="anomaly-modal__box">
<p>Unfortunately, bots use DuckDuckGo too.</p><p>Select all squares containing a duck:</p>
<form id="img-form" method="POST" action="//duckduckgo.com/anomaly.js?sv=html&amp;cc=sre&amp;q=test&amp;o=opaque&amp;r=ase"></form>
<form id="challenge-form" method="POST" action="//duckduckgo.com/anomaly.js?sv=html&amp;cc=sre&amp;q=test&amp;o=opaque&amp;r=ase"></form>
</div></div></body></html>`;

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

describe("search_web with DuckDuckGo (#74)", () => {
  it("POSTs q to html.duckduckgo.com/html/ with the research browser User-Agent, parses uddg-redirected results, dedups canonically, caps snippets, applies domain/recency filters client-side", async () => {
    const { fetchMock, calls } = stubDuckduckgo(() => html(RESULTS_PAGE));

    const result = await searchWebTool.execute("c", {
      query: "widgets",
      engine: "duckduckgo",
      domains: ["example.com", "sub.example.org"],
      excludeDomains: ["bad.example.com"],
      recency: "week",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe("https://html.duckduckgo.com/html/");
    expect(calls[0].init?.method).toBe("POST");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toContain("Mozilla/5.0");
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    // No native filter params: the adapter declares none, filters are client-side (#67).
    expect(String(calls[0].init?.body)).toBe("q=widgets");

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.structuredContent).toMatchObject({
      engine: "duckduckgo",
      tried: ["duckduckgo"],
      fallbacks: [],
      filters: { domains: "client", recency: "partial" },
    });
    // uddg decoded, &amp;rut= dropped; duplicate canonical URL removed; undated kept
    // under recency (partial); off-domain (other.example.org) and excluded dropped;
    // no publishedDate (not reliably present in DDG markup).
    expect(result.structuredContent?.results).toEqual([
      {
        title: "One & Only",
        url: "https://example.com/a?x=1",
        snippet: "s".repeat(600),
        engine: "duckduckgo",
      },
    ]);
  });

  it("maps an HTTP 202 anomaly challenge page to blocked, never an empty success", async () => {
    stubDuckduckgo(() => html(ANOMALY_PAGE, 202));

    const result = await searchWebTool.execute("c", { query: "q", engine: "duckduckgo" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ engine: null, tried: ["duckduckgo"] });
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "duckduckgo", kind: "blocked", message: expect.stringContaining("202") },
    ]);
  });

  it("maps a 200 page carrying anomaly markers to blocked (status alone is not trusted)", async () => {
    stubDuckduckgo(() => html(ANOMALY_PAGE, 200));

    const result = await searchWebTool.execute("c", { query: "q", engine: "duckduckgo" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "duckduckgo", kind: "blocked", message: expect.stringContaining("anomaly") },
    ]);
  });

  it.each([
    [403, "blocked"],
    [429, "rate_limit"],
    [500, "transient"],
    [503, "transient"],
  ])("maps DuckDuckGo HTTP %s to kind %s", async (status, kind) => {
    stubDuckduckgo(() => html(`<html>${status} error</html>`, status));

    const result = await searchWebTool.execute("c", { query: "q", engine: "duckduckgo" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ engine: null, tried: ["duckduckgo"] });
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "duckduckgo",
      kind,
    });
  });

  it("maps a fetch throw to network", async () => {
    stubDuckduckgo(async () => {
      throw new TypeError("fetch failed");
    });

    const result = await searchWebTool.execute("c", { query: "q", engine: "duckduckgo" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "duckduckgo",
      kind: "network",
    });
  });

  it("a 200 results page with no results is an empty success, not blocked", async () => {
    stubDuckduckgo(() => html(`<html><body><p>No results.</p></body></html>`));

    const result = await searchWebTool.execute("c", { query: "q", engine: "duckduckgo" });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      engine: "duckduckgo",
      tried: ["duckduckgo"],
      fallbacks: [],
      results: [],
    });
  });

  it("runs in auto only when WEB_SEARCH_ENGINES lists it, and actually runs then", async () => {
    const { calls } = stubDuckduckgo(() => html(RESULTS_PAGE));
    vi.stubEnv("WEB_SEARCH_ENGINES", "duckduckgo");

    const result = await searchWebTool.execute("c", { query: "q" });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ engine: "duckduckgo", tried: ["duckduckgo"] });
    expect(calls).toHaveLength(1);
  });

  it('is not tried in default auto, but engine:"duckduckgo" always works even when unlisted', async () => {
    const { calls } = stubDuckduckgo(() => html(RESULTS_PAGE));
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa"); // duckduckgo unlisted; EXA_API_KEY is ""
    vi.stubEnv("EXA_API_KEY", "");

    const named = await searchWebTool.execute("c", { query: "q", engine: "duckduckgo" });

    expect(named.isError).toBe(false);
    expect(named.structuredContent).toMatchObject({
      engine: "duckduckgo",
      tried: ["duckduckgo"],
    });
    expect(calls).toHaveLength(1);
  });
});
