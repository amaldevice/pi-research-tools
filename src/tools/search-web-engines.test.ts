import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState } from "../web-search.js";
import { DEFAULT_AUTO_ENGINE_NAMES } from "../engines/registry.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
const exaOk = () =>
  json({ results: [{ title: "Ex", url: "https://ex.example/a", text: "exa snippet" }] });
const tavilyOk = () =>
  json({ results: [{ title: "Tv", url: "https://tv.example/a", content: "tavily snippet" }] });

/** Route stubbed fetch by Engine host; records the engine of each request. */
function stubEngines() {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const engine = String(url).includes("tavily") ? "tavily" : "exa";
    calls.push(engine);
    return engine === "tavily" ? tavilyOk() : exaOk();
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "exa-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-key");
  vi.stubEnv("PARALLEL_API_KEY", "");
  vi.stubEnv("TINYFISH_API_KEY", "");
  vi.stubEnv("SEARXNG_URL", "");
  vi.stubEnv("WEB_SEARCH_ENGINES", "");
  return { fetchMock, calls };
}

beforeEach(() => resetEngineState());
afterEach(() => {
  resetEngineState();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("WEB_SEARCH_ENGINES engine order (#68)", () => {
  it("declares the spec default auto order, with DuckDuckGo excluded", () => {
    expect([...DEFAULT_AUTO_ENGINE_NAMES]).toEqual([
      "exa",
      "tavily",
      "parallel",
      "tinyfish",
      "searxng",
      "exa-mcp",
    ]);
    expect(DEFAULT_AUTO_ENGINE_NAMES).not.toContain("duckduckgo");
  });

  it("defaults to Exa before Tavily and never tries DuckDuckGo", async () => {
    const { calls } = stubEngines();
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ engine: "exa", tried: ["exa"] });
    expect(result.structuredContent?.tried).not.toContain("duckduckgo");
    expect(calls).toEqual(["exa"]);
  });

  it("replaces the order: tavily,exa tries Tavily first and Exa is not needed", async () => {
    const { calls } = stubEngines();
    vi.stubEnv("WEB_SEARCH_ENGINES", "tavily,exa");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.structuredContent).toMatchObject({ engine: "tavily", tried: ["tavily"] });
    expect(calls).toEqual(["tavily"]);
  });

  it("replaces membership: an omitted Engine is excluded from auto", async () => {
    const { calls } = stubEngines();
    vi.stubEnv("WEB_SEARCH_ENGINES", "tavily");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.structuredContent).toMatchObject({ engine: "tavily", tried: ["tavily"] });
    expect(calls).toEqual(["tavily"]); // Exa never fetched, despite its key being set
  });

  it("normalizes case and whitespace and de-duplicates names", async () => {
    const { calls } = stubEngines();
    vi.stubEnv("WEB_SEARCH_ENGINES", " Tavily , EXA , tavily ");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.structuredContent).toMatchObject({ engine: "tavily", tried: ["tavily"] });
    expect(calls).toEqual(["tavily"]);
  });

  it("treats a blank WEB_SEARCH_ENGINES as unset (default order)", async () => {
    stubEngines(); // stubs WEB_SEARCH_ENGINES=""
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.structuredContent).toMatchObject({ engine: "exa", tried: ["exa"] });
  });

  it("reads WEB_SEARCH_ENGINES on every call", async () => {
    stubEngines();
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa");
    const first = await searchWebTool.execute("c", { query: "q" });
    expect(first.structuredContent?.engine).toBe("exa");

    vi.stubEnv("WEB_SEARCH_ENGINES", "tavily");
    const second = await searchWebTool.execute("c", { query: "q" });
    expect(second.structuredContent?.engine).toBe("tavily");
  });

  it("reports an unknown name as a config Fallback and still answers via the next Engine", async () => {
    const { calls } = stubEngines();
    vi.stubEnv("WEB_SEARCH_ENGINES", "frobnicate,exa");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.structuredContent).toMatchObject({ engine: "exa", tried: ["exa"] });
    expect(result.structuredContent?.fallbacks).toHaveLength(1);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "frobnicate",
      kind: "config",
    });
    expect(result.structuredContent?.fallbacks[0].message).toContain("frobnicate");
    expect(result.content[0].text).toContain("frobnicate");
    expect(calls).toEqual(["exa"]);
  });

  it("an unknown-only WEB_SEARCH_ENGINES errors without crashing and without fetching", async () => {
    const { fetchMock } = stubEngines();
    vi.stubEnv("WEB_SEARCH_ENGINES", "frobnicate");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "frobnicate",
      kind: "config",
    });
    expect(result.content[0].text).toContain("frobnicate");
  });

  it("skips a truly unknown name in auto and still answers via the next Engine", async () => {
    const { calls } = stubEngines();
    // All known Engines are registered now (parallel #70, tinyfish #71,
    // searxng #72, exa-mcp #73, duckduckgo #74), so no known-but-unregistered
    // name remains to exercise the silent-skip path; use an unknown name,
    // which is reported as a config Fallback instead of silently dropped.
    vi.stubEnv("WEB_SEARCH_ENGINES", "frobnicate,exa");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      engine: "exa",
      tried: ["exa"],
    });
    expect(result.structuredContent?.fallbacks).toHaveLength(1);
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "frobnicate",
      kind: "config",
    });
    expect(calls).toEqual(["exa"]);
  });

  it("with only an unconfigured Engine listed, errors listing its env var without fetching", async () => {
    const { fetchMock } = stubEngines();
    // duckduckgo (#74) is registered and keyless, so it would run if listed;
    // pin this to SearXNG with SEARXNG_URL unset (stubbed "") instead.
    vi.stubEnv("WEB_SEARCH_ENGINES", "searxng");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("SEARXNG_URL");
  });

  it("with nothing configured, the error lists the env vars to set", async () => {
    const { fetchMock } = stubEngines();
    // Keyless Exa MCP (#73) is always ready, so scope this to the keyed Engines.
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa,tavily,parallel");
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("EXA_API_KEY");
    expect(result.content[0].text).toContain("TAVILY_API_KEY");
  });
});
