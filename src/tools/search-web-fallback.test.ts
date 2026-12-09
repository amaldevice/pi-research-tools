import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWebTool } from "./search-web.js";
import { resetEngineState, transitionForKind } from "../web-search.js";

type Handler = (init?: RequestInit) => Promise<Response> | Response;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function exaOk(
  results: unknown[] = [{ title: "Ex", url: "https://ex.example/a", text: "exa snippet" }],
) {
  return json({ results });
}
function tavilyOk(
  results: unknown[] = [
    {
      title: "Tv",
      url: "https://tv.example/a",
      content: "tavily snippet",
      published_date: "2026-02-03 04:05:06",
    },
  ],
) {
  return json({ results });
}

/** Route stubbed fetch by Engine host; records calls and max concurrency. */
function stubEngines(handlers: { exa: Handler; tavily: Handler }) {
  let active = 0;
  let maxActive = 0;
  const calls: Array<{ engine: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const engine = String(url).includes("tavily") ? "tavily" : "exa";
    calls.push({ engine, init });
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      return await handlers[engine](init);
    } finally {
      active -= 1;
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXA_API_KEY", "exa-key");
  vi.stubEnv("TAVILY_API_KEY", "tavily-key");
  // #70/#71/#72 add Parallel, TinyFish, then SearXNG in `auto`; these #64
  // tests stay Exa/Tavily-only by leaving them keyless.
  vi.stubEnv("PARALLEL_API_KEY", "");
  vi.stubEnv("TINYFISH_API_KEY", "");
  vi.stubEnv("SEARXNG_URL", "");
  // #73 adds keyless Exa MCP last (cannot be left keyless); keep these #64 tests scoped via the order env var.
  vi.stubEnv("WEB_SEARCH_ENGINES", "exa,tavily,parallel,tinyfish,searxng");
  return { fetchMock, calls, maxActive: () => maxActive };
}

function hangUntilAbort(init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal as AbortSignal | undefined;
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
      once: true,
    });
  });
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

describe("fallback chain (#64)", () => {
  it("auto falls back from a failed Exa to Tavily, sequentially, with the Answered-by line", async () => {
    const { calls, maxActive } = stubEngines({
      exa: () => json({ error: "no credits", tag: "NO_MORE_CREDITS" }, 402),
      tavily: () => tavilyOk(),
    });

    const result = await searchWebTool.execute("c", { query: "widgets" });

    expect(result.isError).toBe(false);
    expect(Value.Check(searchWebTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.structuredContent).toMatchObject({
      engine: "tavily",
      tried: ["exa", "tavily"],
      fallbacks: [{ engine: "exa", kind: "quota", message: "no credits" }],
    });
    expect(result.structuredContent?.results).toEqual([
      {
        title: "Tv",
        url: "https://tv.example/a",
        snippet: "tavily snippet",
        engine: "tavily",
        publishedDate: "2026-02-03",
      },
    ]);
    expect(calls.map((c) => c.engine)).toEqual(["exa", "tavily"]);
    expect(maxActive()).toBe(1);
    expect(result.content[0].text).toContain("Answered by tavily after exa (quota)");

    const tavilyInit = calls[1].init as RequestInit;
    expect((tavilyInit.headers as Record<string, string>).Authorization).toBe("Bearer tavily-key");
    expect(JSON.parse(tavilyInit.body as string)).toMatchObject({
      query: "widgets",
      max_results: 10,
    });
  });

  it.each([
    [401, "auth"],
    [429, "rate_limit"],
    [432, "quota"],
    [433, "quota"],
    [500, "transient"],
    [503, "transient"],
  ])("Tavily maps %s to %s", async (status, kind) => {
    stubEngines({
      exa: () => exaOk(),
      tavily: () => json({ detail: { error: "tavily boom" } }, status),
    });
    const result = await searchWebTool.execute("c", { query: "q", engine: "tavily" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "tavily", kind, message: "tavily boom" },
    ]);
  });

  it("empty answer moves on with no cooldown; all-empty succeeds with tried filled", async () => {
    const s = stubEngines({ exa: () => exaOk([]), tavily: () => tavilyOk([]) });
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ results: [], tried: ["exa", "tavily"] });
    expect(s.calls.map((c) => c.engine)).toEqual(["exa", "tavily"]);

    // No cooldown from empty: Exa is asked first again on the next call.
    resetEngineState();
    stubEngines({ exa: () => exaOk(), tavily: () => tavilyOk() });
    const again = await searchWebTool.execute("c", { query: "q" });
    expect(again.structuredContent?.engine).toBe("exa");
  });

  it("quota cooldown defaults to 1 hour and an expired cooldown returns to ready", async () => {
    vi.useFakeTimers();
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        return exaCalls === 1 ? json({ error: "no credits" }, 402) : exaOk();
      },
      tavily: () => tavilyOk(),
    });

    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);

    const skipped = await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1); // cooling_down: skipped in auto
    expect(skipped.structuredContent).toMatchObject({ engine: "tavily", tried: ["tavily"] });

    await vi.advanceTimersByTimeAsync(59 * 60_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(61_000);
    const after = await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(2);
    expect(after.structuredContent?.engine).toBe("exa");
  });

  it("Retry-After as seconds sets the quota cooldown", async () => {
    vi.useFakeTimers();
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        return exaCalls === 1
          ? json({ error: "no credits" }, 402, { "retry-after": "120" })
          : exaOk();
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(119_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(2);
  });

  it("Retry-After as an HTTP date sets the cooldown", async () => {
    vi.useFakeTimers();
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        if (exaCalls > 1) return exaOk();
        const when = new Date(Date.now() + 90_000).toUTCString();
        return json({ error: "no credits" }, 402, { "retry-after": when });
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(89_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(2);
  });

  it("rate_limit defaults to 60s and a Retry-After is capped at 5 minutes", async () => {
    vi.useFakeTimers();
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        return exaCalls === 1
          ? json({ error: "slow down" }, 429, { "retry-after": "3600" })
          : exaOk();
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(299_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(2);

    // Default 60s for rate_limit.
    resetEngineState();
    let calls2 = 0;
    stubEngines({
      exa: () => {
        calls2 += 1;
        return calls2 === 1 ? json({ error: "slow down" }, 429) : exaOk();
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(59_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(calls2).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(calls2).toBe(2);
  });

  it("the transition table maps every kind exactly", () => {
    expect(transitionForKind("auth")).toEqual({ state: "disabled_for_session" });
    expect(transitionForKind("config")).toEqual({ state: "disabled_for_session" });
    expect(transitionForKind("quota")).toEqual({ state: "cooling_down", durationMs: 3_600_000 });
    expect(transitionForKind("quota", 5_000)).toEqual({
      state: "cooling_down",
      durationMs: 5_000,
    });
    expect(transitionForKind("rate_limit")).toEqual({
      state: "cooling_down",
      durationMs: 60_000,
    });
    expect(transitionForKind("rate_limit", 3_600_000)).toEqual({
      state: "cooling_down",
      durationMs: 300_000,
    });
    expect(transitionForKind("rate_limit", 5_000)).toEqual({
      state: "cooling_down",
      durationMs: 5_000,
    });
    expect(transitionForKind("blocked")).toEqual({
      state: "cooling_down",
      durationMs: 30 * 60_000,
    });
    expect(transitionForKind("transient")).toEqual({ state: "cooling_down", durationMs: 30_000 });
    expect(transitionForKind("network")).toEqual({ state: "cooling_down", durationMs: 30_000 });
  });

  it("auth disables for the session; a named Engine is then refused naming the reason", async () => {
    vi.useFakeTimers();
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        return json({ error: "bad key" }, 401);
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(2 * 24 * 3600_000);
    const auto = await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);
    expect(auto.structuredContent?.engine).toBe("tavily");

    const named = await searchWebTool.execute("c", { query: "q", engine: "exa" });
    expect(exaCalls).toBe(1);
    expect(named.isError).toBe(true);
    expect(named.structuredContent?.engine).toBeNull();
    expect(named.content[0].text).toContain("disabled_for_session");
    expect(named.content[0].text).toContain("bad key");
  });

  it("transient failure cools for 30 seconds", async () => {
    vi.useFakeTimers();
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        return exaCalls === 1 ? json({ error: "overloaded" }, 503) : exaOk();
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(29_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(2);
  });

  it("a named Engine is tried while cooling_down, and its success does not clear the cooldown", async () => {
    let exaCalls = 0;
    stubEngines({
      exa: () => {
        exaCalls += 1;
        return exaCalls === 1 ? json({ error: "no credits" }, 402) : exaOk();
      },
      tavily: () => tavilyOk(),
    });
    await searchWebTool.execute("c", { query: "q" }); // exa quota -> tavily
    expect(exaCalls).toBe(1);

    const named = await searchWebTool.execute("c", { query: "q", engine: "exa" });
    expect(exaCalls).toBe(2); // tried despite cooling_down
    expect(named.isError).toBe(false);
    expect(named.structuredContent?.engine).toBe("exa");

    // Success never changes state: auto still skips Exa.
    const auto = await searchWebTool.execute("c", { query: "q" });
    expect(exaCalls).toBe(2);
    expect(auto.structuredContent?.engine).toBe("tavily");
  });

  it("a named Engine with no key is refused naming the variable, with no fetch", async () => {
    const { fetchMock } = stubEngines({ exa: () => exaOk(), tavily: () => tavilyOk() });
    vi.stubEnv("EXA_API_KEY", "");
    const result = await searchWebTool.execute("c", { query: "q", engine: "exa" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("EXA_API_KEY");
    expect(result.structuredContent?.engine).toBeNull();
  });

  it("all-fail is an error with engine null, headline ranked by kind, one hint per Engine", async () => {
    stubEngines({
      // quota on Exa, auth on Tavily: auth must headline despite coming second in the chain
      exa: () => json({ error: "no credits" }, 402),
      tavily: () => json({ detail: { error: "bad tavily key" } }, 401),
    });
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.engine).toBeNull();
    // S4: only attempted failures appear in fallbacks. Parallel/TinyFish/SearXNG
    // were skipped (no_key), never attempted, so they are absent (#60 Payload:
    // "one per Engine that failed before the answer").
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "exa", kind: "quota", message: "no credits" },
      { engine: "tavily", kind: "auth", message: "bad tavily key" },
    ]);

    const text = result.content[0].text;
    const lines = text.split("\n");
    const headline = lines.find((l) => l.startsWith("Error:"));
    expect(headline).toContain("auth");
    expect(headline).toContain("tavily");
    // One action hint per failed Engine.
    expect(text).toMatch(/exa[\s\S]*quota[\s\S]*wait/i);
    expect(text).toMatch(/tavily[\s\S]*auth[\s\S]*(key|set)/i);
    // Headline comes before the per-Engine lines.
    expect(text.indexOf(headline as string)).toBeLessThan(text.indexOf("no credits"));
  });

  it("with nothing configured the error lists the environment variables to set", async () => {
    const { fetchMock } = stubEngines({ exa: () => exaOk(), tavily: () => tavilyOk() });
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("EXA_API_KEY");
    expect(result.content[0].text).toContain("TAVILY_API_KEY");
  });

  it("environment is read on every call: a newly set key is picked up (no_key is not stored)", async () => {
    stubEngines({ exa: () => exaOk(), tavily: () => tavilyOk() });
    vi.stubEnv("EXA_API_KEY", "");
    const first = await searchWebTool.execute("c", { query: "q" });
    expect(first.structuredContent?.engine).toBe("tavily");
    vi.stubEnv("EXA_API_KEY", "exa-key");
    const second = await searchWebTool.execute("c", { query: "q" });
    expect(second.structuredContent?.engine).toBe("exa");
    expect(second.structuredContent?.tried).toContain("exa");
  });

  it("an Engine timeout (8s) moves on to the next Engine", async () => {
    vi.useFakeTimers();
    stubEngines({
      exa: (init) => hangUntilAbort(init),
      tavily: () => tavilyOk(),
    });
    const pending = searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(8_000);
    const result = await pending;
    expect(result.isError).toBe(false);
    expect(result.structuredContent?.engine).toBe("tavily");
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "exa",
      kind: "network",
    });
    expect(result.structuredContent?.fallbacks[0].message).toMatch(/timed out/i);
  });

  it("the 8s budget covers reading the body", async () => {
    vi.useFakeTimers();
    stubEngines({
      exa: () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: () => new Promise(() => {}), // body never arrives
        }) as unknown as Response,
      tavily: () => tavilyOk(),
    });
    const pending = searchWebTool.execute("c", { query: "q" });
    await vi.advanceTimersByTimeAsync(8_000);
    const result = await pending;
    expect(result.structuredContent?.engine).toBe("tavily");
    expect(result.structuredContent?.fallbacks[0]).toMatchObject({
      engine: "exa",
      kind: "network",
    });
  });

  it("S4: engines skipped for no_key never appear in fallbacks or the Answered-by line", async () => {
    // Exa skipped (no key), Tavily attempted and fails (quota), then ... only
    // Tavily was attempted-failed before the answer, so only it is listed.
    stubEngines({
      exa: () => exaOk(),
      tavily: () => json({ detail: { error: "tavily quota" } }, 432),
    });
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa,tavily");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(true); // Tavily failed, nobody left to answer
    expect(result.structuredContent?.tried).toEqual(["tavily"]);
    expect(result.structuredContent?.fallbacks).toEqual([
      { engine: "tavily", kind: "quota", message: "tavily quota" },
    ]);
    expect(result.content[0].text).not.toContain("exa");
  });

  it("S4: a keyless-only success (Exa MCP) has empty fallbacks and no Answered-by line", async () => {
    const mcpText =
      "Title: MCP docs\nURL: https://docs.example.com/mcp\nPublished: 2026-12-05\nHighlights:\nhi there";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        expect(String(url)).toContain("mcp.exa.ai");
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: mcpText }], isError: false } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }),
    );
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("PARALLEL_API_KEY", "");
    vi.stubEnv("TINYFISH_API_KEY", "");
    vi.stubEnv("SEARXNG_URL", "");
    vi.stubEnv("WEB_SEARCH_ENGINES", "");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      engine: "exa-mcp",
      tried: ["exa-mcp"],
      fallbacks: [],
    });
    expect(result.content[0].text).not.toContain("Answered by");
  });

  it("S6: one attempted failure + one empty answer (none with results) is a success by the empty Engine", async () => {
    // Pinned semantics (#60): Payload `engine` is "who answered, or null when
    // every Engine failed" and "An all-empty answer is a success". An Engine
    // that answered empty did not fail, so a mixed fail+empty chain succeeds
    // with engine = the empty answerer, results [], and the attempted failure
    // still in fallbacks (internally consistent fields).
    stubEngines({
      exa: () => json({ error: "no credits" }, 402),
      tavily: () => tavilyOk([]),
    });
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa,tavily");
    const result = await searchWebTool.execute("c", { query: "q" });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      engine: "tavily",
      results: [],
      tried: ["exa", "tavily"],
      fallbacks: [{ engine: "exa", kind: "quota", message: "no credits" }],
    });
    expect(result.content[0].text).toContain("Answered by tavily after exa (quota)");
    expect(result.content[0].text).toContain("No results found.");
  });

  it("user cancel stops the whole chain", async () => {
    vi.useFakeTimers();
    const { calls } = stubEngines({
      exa: (init) => hangUntilAbort(init),
      tavily: () => tavilyOk(),
    });
    const caller = new AbortController();
    const pending = searchWebTool.execute("c", { query: "q" }, caller.signal);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.engine)).toEqual(["exa"]);
    caller.abort();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.engine).toBeNull();
    expect(calls.map((c) => c.engine)).toEqual(["exa"]); // Tavily never tried
  });
});
