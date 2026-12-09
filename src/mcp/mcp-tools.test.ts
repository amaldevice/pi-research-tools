import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createFetchPageTool } from "../tools/fetch-page.js";
import { createDeepResearchTool } from "../tools/deep-research.js";
import { resetArxivThrottle } from "../providers/arxiv.js";
import { resetEngineState } from "../web-search.js";
import { MCP_RESULT_MAX_CHARS, createMcpProtocol, createMcpTools } from "./server.js";
import { CORE_TOOL_NAMES, parseMcpToolsFlag, resolveToolNames } from "./tool-selection.js";

async function listTools(protocol: ReturnType<typeof createMcpProtocol>) {
  await protocol.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    },
  });
  const [res] = await protocol.handle({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  return res.result?.tools as Array<Record<string, any>>;
}

async function callTool(
  protocol: ReturnType<typeof createMcpProtocol>,
  name: string,
  args: Record<string, unknown>,
) {
  await protocol.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    },
  });
  const [res] = await protocol.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return res;
}

function resultText(res: Awaited<ReturnType<typeof callTool>>): string {
  const content = res.result?.content as Array<{ text: string }> | undefined;
  return content?.[0]?.text ?? "";
}

// --- loopback page server (fetch_page / deep_research happy paths) ----------
const pages = new Map<string, string>();
let pageServer: Server;
let pageBase = "";

beforeAll(async () => {
  pageServer = createServer((req, res) => {
    const body = pages.get(new URL(req.url ?? "/", "http://x").pathname);
    if (body === undefined) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("nope");
    }
    res.writeHead(200, { "content-type": "text/markdown" });
    res.end(body);
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const addr = pageServer.address();
  if (typeof addr !== "object" || addr === null) throw new Error("no loopback address");
  pageBase = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
});

const crossrefJson = readFileSync(
  new URL("../providers/fixtures/crossref-search.json", import.meta.url),
  "utf8",
);

afterEach(() => {
  pages.clear();
  resetArxivThrottle();
  resetEngineState();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("MCP core tool set (#117)", () => {
  it("tools/list defaults to the core five with short descriptions, annotations, no outputSchema", async () => {
    const tools = await listTools(createMcpProtocol());
    expect(tools.map((t) => t.name)).toEqual([
      "search_web",
      "fetch_page",
      "deep_research",
      "academic_search",
      "paper_detail",
    ]);
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeLessThanOrEqual(300);
      expect(tool.outputSchema).toBeUndefined();
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
    }
    const size = JSON.stringify(tools).length;
    // AC: core tools/list under about 4,000 chars; assert with margin.
    expect(size).toBeLessThan(4500);
    console.log(`core tools/list JSON size: ${size}`);
  });

  it("fetch_page MCP schema drops browser and defaults/caps maxChars at 12000/30000", async () => {
    const tools = await listTools(createMcpProtocol());
    const fetchPage = tools.find((t) => t.name === "fetch_page")!;
    expect(fetchPage.inputSchema.properties).not.toHaveProperty("browser");
    expect(fetchPage.inputSchema.properties.maxChars.default).toBe(12000);
    expect(fetchPage.inputSchema.properties.maxChars.maximum).toBe(30000);
  });

  it("--tools selection: default core, all widens, groups and names compose, download only by all/name", () => {
    expect(resolveToolNames(undefined)).toEqual([...CORE_TOOL_NAMES]);
    expect(resolveToolNames("all")).toContain("download_paper");
    expect(resolveToolNames("all")).toHaveLength(10);
    expect(resolveToolNames("download_paper")).toEqual(["download_paper"]);
    expect(resolveToolNames("core,cite,snowball")).toEqual([
      ...CORE_TOOL_NAMES,
      "cite",
      "snowball",
    ]);
    expect(resolveToolNames("cite")).toEqual(["cite"]);
    expect(() => resolveToolNames("bogus")).toThrow(/bogus/);
    expect(() => resolveToolNames("core,bogus")).toThrow(/bogus/);
  });

  it("parseMcpToolsFlag reads --tools forms and rejects unknown mcp flags/values", () => {
    expect(parseMcpToolsFlag([])).toBeUndefined();
    expect(parseMcpToolsFlag(["--tools", "all"])).toBe("all");
    expect(parseMcpToolsFlag(["--tools=all"])).toBe("all");
    expect(() => parseMcpToolsFlag(["--bogus"])).toThrow(/--bogus/);
    expect(() => parseMcpToolsFlag(["--tools"])).toThrow(/--tools/);
    expect(() => parseMcpToolsFlag(["extra"])).toThrow(/extra/);
  });

  it("download_paper is not read-only in the all set", async () => {
    const tools = await listTools(createMcpProtocol(resolveToolNames("all")));
    const download = tools.find((t) => t.name === "download_paper")!;
    expect(download.annotations.readOnlyHint).toBe(false);
    expect(tools.map((t) => t.name)).toHaveLength(10);
  });

  it("academic_search happy path in-process (stubbed provider fetch), one channel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        if (String(input).includes("api.crossref.org"))
          return new Response(crossrefJson, { status: 200 });
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }),
    );
    const res = await callTool(createMcpProtocol(), "academic_search", {
      query: "retrieval augmented generation",
      provider: "crossref",
      numResults: 3,
    });
    expect(res.error).toBeUndefined();
    expect(res.result?.structuredContent).toBeUndefined();
    expect(res.result?.isError).toBe(false);
    expect(resultText(res)).toContain("Retrieval-Augmented Generation");
    expect(resultText(res).length).toBeLessThanOrEqual(MCP_RESULT_MAX_CHARS);
  });

  it("paper_detail happy path in-process (stubbed provider fetch), one channel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("api.crossref.org"))
          return new Response(
            JSON.stringify({
              message: {
                DOI: "10.1234/abc",
                title: ["Crossref Title"],
                author: [{ given: "Ada", family: "Lovelace" }],
                "container-title": ["Journal of Widgets"],
                published: { "date-parts": [[2020, 3, 1]] },
                abstract: "A short abstract about widgets.",
                URL: "https://doi.org/10.1234/abc",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        return new Response("not found", { status: 404 });
      }),
    );
    const res = await callTool(createMcpProtocol(), "paper_detail", { id: "10.1234/abc" });
    expect(res.error).toBeUndefined();
    expect(res.result?.structuredContent).toBeUndefined();
    expect(res.result?.isError).toBe(false);
    expect(resultText(res)).toContain("Crossref Title");
  });

  it("fetch_page happy path in-process: loopback allowed via injected tool, default 12000 cap", async () => {
    pages.set("/big", `# Big\n\n${"widget cache content here. ".repeat(2000)}`);
    const protocol = createMcpProtocol(undefined, {
      fetchPageTool: createFetchPageTool({ isBlockedAddress: () => false }),
    });
    const res = await callTool(protocol, "fetch_page", { url: `${pageBase}/big` });
    expect(res.error).toBeUndefined();
    expect(res.result?.structuredContent).toBeUndefined();
    expect(res.result?.isError).toBe(false);
    const text = resultText(res);
    expect(text).toContain("widget cache content");
    expect(text.length).toBeLessThan(13_000); // 12,000 content + rendering overhead
    expect(text.length).toBeLessThanOrEqual(MCP_RESULT_MAX_CHARS);
  });

  it("fetch_page adapter clamps maxChars to 30000 and strips browser before execute", async () => {
    pages.set("/big", `# Big\n\n${"widget cache content here. ".repeat(4000)}`);
    const [tool] = createMcpTools(["fetch_page"], {
      fetchPageTool: createFetchPageTool({ isBlockedAddress: () => false }),
    });
    const outcome = await tool!.execute("call-1", {
      url: `${pageBase}/big`,
      maxChars: 999_999,
      browser: true,
    } as Record<string, unknown>);
    expect(outcome.isError).toBe(false);
    expect(outcome.text.length).toBeLessThanOrEqual(MCP_RESULT_MAX_CHARS);
    // Clamped at 30,000 chars of content (plus rendering overhead), not 999,999.
    expect(outcome.text.length).toBeLessThan(32_000);
  });

  it("fetch_page over the schema maximum is -32602 through the protocol", async () => {
    const res = await callTool(createMcpProtocol(), "fetch_page", {
      url: "https://example.com/page",
      maxChars: 30_001,
    });
    expect(res.error?.code).toBe(-32602);
  });

  it("deep_research happy path in-process (stubbed Engine + loopback page), one channel", async () => {
    const block = `The widget cache stores widget cache entries efficiently. `.repeat(6);
    pages.set("/dense", `# Dense Guide\n\n${block}\n\n${block}extra unique wording here`);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [{ title: "Dense", url: `${pageBase}/dense`, text: "dense snippet" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    vi.stubEnv("EXA_API_KEY", "test-key");
    vi.stubEnv("WEB_SEARCH_ENGINES", "exa");
    const protocol = createMcpProtocol(undefined, {
      deepResearchTool: createDeepResearchTool({ isBlockedAddress: () => false }),
    });
    const res = await callTool(protocol, "deep_research", { query: "widget cache" });
    expect(res.error).toBeUndefined();
    expect(res.result?.structuredContent).toBeUndefined();
    expect(res.result?.isError).toBe(false);
    const text = resultText(res);
    expect(text).toContain("widget cache");
    expect(text.length).toBeLessThanOrEqual(MCP_RESULT_MAX_CHARS);
  });

  it("hard 32,000-char cap truncates an oversized rendering", async () => {
    const huge = {
      name: "deep_research",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      execute: async () => ({
        content: [{ type: "text" as const, text: "x".repeat(50_000) }],
        isError: false,
      }),
    };
    const [tool] = createMcpTools(["deep_research"], {
      deepResearchTool: huge as never,
    });
    const outcome = await tool!.execute("call-1", { query: "q" });
    expect(outcome.text.length).toBeLessThanOrEqual(MCP_RESULT_MAX_CHARS);
    expect(outcome.text).toContain("[truncated");
  });
});
