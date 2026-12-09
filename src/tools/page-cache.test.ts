import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPageCache } from "../fetch/page-cache.js";
import { resetEngineState } from "../web-search.js";
import { createDeepResearchTool } from "./deep-research.js";
import { createFetchPageTool } from "./fetch-page.js";

/** Loopback page server with per-path request counting and redirect support. */
const pages = new Map<string, { status: number; body: string; type?: string }>();
const hits = new Map<string, number>();
let server: Server;
let base = "";

function page(path: string, body: string, opts: { status?: number; type?: string } = {}) {
  pages.set(path, { status: opts.status ?? 200, body, type: opts.type ?? "text/markdown" });
}

function hitCount(path: string): number {
  return hits.get(path) ?? 0;
}

function stubEngine(results: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ results }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
  vi.stubEnv("EXA_API_KEY", "test-key");
  vi.stubEnv("WEB_SEARCH_ENGINES", "exa");
}

function block(seed: string, repeats = 3): string {
  return `The widget cache ${seed} ${"stores widget cache entries efficiently. ".repeat(repeats)}`;
}

function tools(cache: ReturnType<typeof createPageCache>) {
  return {
    deep: createDeepResearchTool({ isBlockedAddress: () => false, pageCache: cache }),
    fetchPage: createFetchPageTool({ isBlockedAddress: () => false, pageCache: cache }),
  };
}

const GUIDE =
  "# Widget Guide\n\n" +
  block("alpha", 6) +
  "\n\n" +
  "Extra trailing detail about widget cache tuning and maintenance schedules. ".repeat(4);

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    hits.set(path, (hits.get(path) ?? 0) + 1);
    if (path === "/redir") {
      res.writeHead(302, { location: "/target" });
      return res.end();
    }
    const hit = pages.get(path);
    if (!hit) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("nope");
    }
    res.writeHead(hit.status, { "content-type": hit.type ?? "text/plain" });
    res.end(hit.body);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) throw new Error("no server address");
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  pages.clear();
  hits.clear();
  resetEngineState();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete process.env.FETCH_PAGE_BROWSER_BIN;
});

describe("page cache shared by deep_research and fetch_page", () => {
  it("drill-down after a Digest makes no second request and applies fetch_page's maxChars cut to the cached full text", async () => {
    page("/guide", GUIDE);
    stubEngine([{ title: "Guide", url: `${base}/guide`, text: "snippet" }]);
    const cache = createPageCache();
    const { deep, fetchPage } = tools(cache);

    const digest = await deep.execute("call-1", { query: "widget cache" });
    expect(digest.isError).toBe(false);
    expect(hitCount("/guide")).toBe(1);

    const result = await fetchPage.execute("call-2", { url: `${base}/guide`, maxChars: 50 });
    expect(result.isError).toBe(false);
    expect(hitCount("/guide")).toBe(1);
    const payload = result.structuredContent as {
      content: string;
      totalChars: number;
      truncated: boolean;
      title: string;
      finalUrl: string;
      strategy: string;
    };
    expect(payload.content).toBe(GUIDE.slice(0, 50));
    expect(payload.totalChars).toBe(GUIDE.length);
    expect(payload.truncated).toBe(true);
    expect(payload.title).toBe("Widget Guide");
    expect(payload.finalUrl).toBe(`${base}/guide`);
    expect(payload.strategy).toBe("http");
  });

  it("a page that gave no Passage (below the relevance floor) is fetched again, while the contributing page is not", async () => {
    page("/strong", `# Strong\n\n${block("strong", 8)}`);
    page(
      "/weak",
      `# Weak\n\nWidget ${"gardening weather cooking travel music sports history geography filler text. ".repeat(4)}`,
    );
    stubEngine([
      { title: "Strong", url: `${base}/strong`, text: "s" },
      { title: "Weak", url: `${base}/weak`, text: "w" },
    ]);
    const cache = createPageCache();
    const { deep, fetchPage } = tools(cache);

    await deep.execute("call-1", { query: "widget cache" });
    expect(hitCount("/strong")).toBe(1);
    expect(hitCount("/weak")).toBe(1);

    await fetchPage.execute("call-2", { url: `${base}/strong` });
    expect(hitCount("/strong")).toBe(1);

    await fetchPage.execute("call-3", { url: `${base}/weak` });
    expect(hitCount("/weak")).toBe(2);
  });

  it("a snippet-status page (thin page, snippet Passage) is not cached", async () => {
    page("/thin", "hi");
    stubEngine([{ title: "Thin", url: `${base}/thin`, text: block("fromsnippet", 4) }]);
    const cache = createPageCache();
    const { deep, fetchPage } = tools(cache);

    const digest = await deep.execute("call-1", { query: "widget cache" });
    const payload = digest.structuredContent as { sources: { status: string }[] };
    expect(payload.sources[0].status).toBe("snippet");
    expect(hitCount("/thin")).toBe(1);

    const result = await fetchPage.execute("call-2", { url: `${base}/thin` });
    expect(hitCount("/thin")).toBe(2);
    expect((result.structuredContent as { content: string }).content).toBe("hi");
  });

  it("entries expire after the 10-minute lifetime under an injected clock", async () => {
    page("/guide", GUIDE);
    stubEngine([{ title: "Guide", url: `${base}/guide`, text: "snippet" }]);
    let now = 1_000_000;
    const cache = createPageCache({ now: () => now });
    const { deep, fetchPage } = tools(cache);

    await deep.execute("call-1", { query: "widget cache" });
    await fetchPage.execute("call-2", { url: `${base}/guide` });
    expect(hitCount("/guide")).toBe(1);

    now += 10 * 60_000 + 1;
    await fetchPage.execute("call-3", { url: `${base}/guide` });
    expect(hitCount("/guide")).toBe(2);
  });

  it("aliases the requested URL to the final URL after a redirect", async () => {
    page("/target", GUIDE);
    stubEngine([{ title: "Guide", url: `${base}/redir`, text: "snippet" }]);
    const cache = createPageCache();
    const { deep, fetchPage } = tools(cache);

    await deep.execute("call-1", { query: "widget cache" });
    expect(hitCount("/redir")).toBe(1);
    expect(hitCount("/target")).toBe(1);

    const viaRequested = await fetchPage.execute("call-2", { url: `${base}/redir` });
    expect(hitCount("/redir")).toBe(1);
    expect(hitCount("/target")).toBe(1);
    expect((viaRequested.structuredContent as { finalUrl: string }).finalUrl).toBe(
      `${base}/target`,
    );

    await fetchPage.execute("call-3", { url: `${base}/target` });
    expect(hitCount("/target")).toBe(1);
  });

  it("fetch_page alone never populates the cache", async () => {
    page("/guide", GUIDE);
    const cache = createPageCache();
    const { fetchPage } = tools(cache);

    await fetchPage.execute("call-1", { url: `${base}/guide` });
    await fetchPage.execute("call-2", { url: `${base}/guide` });
    expect(hitCount("/guide")).toBe(2);
  });

  it("a page over the 500,000-character per-page limit is not cached", async () => {
    const big = `# Big\n\n${block("bigpage", 6)}\n\n${"fillerword ".repeat(60_000)}`;
    expect(big.length).toBeGreaterThan(500_000);
    page("/big", big);
    stubEngine([{ title: "Big", url: `${base}/big`, text: "snippet" }]);
    const cache = createPageCache();
    const { deep, fetchPage } = tools(cache);

    const digest = await deep.execute("call-1", { query: "widget cache" });
    const payload = digest.structuredContent as { passages: unknown[] };
    expect(payload.passages.length).toBeGreaterThan(0);
    expect(hitCount("/big")).toBe(1);

    await fetchPage.execute("call-2", { url: `${base}/big` });
    expect(hitCount("/big")).toBe(2);
  });

  it("the browser strategy bypasses a cached page entirely", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-research-cache-browser-"));
    const bin = join(dir, "fake-agent-browser.cjs");
    const browserText = "Rendered by the browser strategy, definitely not the cached text. ".repeat(
      5,
    );
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("agent-browser 0.45.0"); process.exit(0); }
if (args.includes("batch")) {
  const url = (args.find((a) => a.startsWith("open ")) ?? "").slice(5);
  console.log(JSON.stringify([
    { command: ["open", url], error: null, result: { targetId: "T1", title: "Browser Title", url }, success: true },
    { command: ["wait", "--load", "networkidle"], error: null, result: {}, success: true },
    { command: ["read"], error: null, result: { content: ${JSON.stringify(browserText)}, contentType: "text/html", finalUrl: url, source: "active-tab-html", truncated: false, url }, success: true },
  ]));
  process.exit(0);
}
if (args.includes("close")) { console.log(JSON.stringify({ success: true })); process.exit(0); }
process.exit(1);
`,
    );
    chmodSync(bin, 0o755);
    process.env.FETCH_PAGE_BROWSER_BIN = bin;

    const cache = createPageCache();
    const url = "https://example.com/app";
    cache.put(url, {
      title: "Cached Title",
      text: "cached text that the browser strategy must not return",
      contentType: "text/html",
      finalUrl: url,
    });
    const fetchPage = createFetchPageTool({
      isBlockedAddress: () => false,
      resolveHost: async () => ["93.184.215.14"],
      pageCache: cache,
    });

    const result = await fetchPage.execute("call-1", { url, browser: true });
    const payload = result.structuredContent as {
      strategy: string;
      content: string;
      title: string;
    };
    expect(payload.strategy).toBe("browser");
    expect(payload.content).toBe(browserText);
    expect(payload.title).toBe("Browser Title");
  });
});
