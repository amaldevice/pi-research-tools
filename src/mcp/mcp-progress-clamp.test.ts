import { describe, expect, it, vi } from "vitest";
import { McpProtocol, type McpToolDef } from "./protocol.js";
import { createMcpProtocol, resolveMcpMaxMs } from "./server.js";
import { createDeepResearchTool } from "../tools/deep-research.js";

type Notify = Record<string, any>;

function protocolWith(tool: McpToolDef, sink: Notify[]) {
  return new McpProtocol(
    [tool],
    { name: "t", version: "1" },
    {
      onNotification: (n) => sink.push(n),
    },
  );
}

async function init(p: McpProtocol) {
  await p.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    },
  });
}

function slowTool(): { tool: McpToolDef; emit: (s: string) => void; sawAbort: () => boolean } {
  let emit: (s: string) => void = () => {};
  let aborted = false;
  const tool: McpToolDef = {
    name: "deep_research",
    description: "x",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    execute: (_id, _params, signal, onUpdate) => {
      emit = (s) => onUpdate?.({ content: [{ text: s }] });
      emit("searching 0/1");
      return new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
        setTimeout(() => {
          emit("reading 0/1");
          emit("ranking");
          resolve({ text: "done", isError: false });
        }, 60_000).unref?.();
      });
    },
  };
  return { tool, emit: (s) => emit(s), sawAbort: () => aborted };
}

const call = (id: number, meta?: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "deep_research", arguments: { query: "q" }, ...(meta ? { _meta: meta } : {}) },
});

describe("MCP progress + cancel (#118, in-process)", () => {
  it("emits notifications/progress only with a legacy progressToken, monotonic, none after response", async () => {
    const sink: Notify[] = [];
    const { tool } = slowTool();
    // Use a fast variant: replace execute timing by cancelling after progress.
    const p = protocolWith(tool, sink);
    await init(p);
    const pending = p.handle(call(2, { progressToken: "tok-1" }));
    await vi.waitFor(() => expect(sink.length).toBeGreaterThanOrEqual(1));
    await p.handle({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 2 },
    });
    const responses = await pending;
    expect(responses).toEqual([]);
    const progress = sink.filter((n) => n.method === "notifications/progress");
    expect(progress[0].params.progressToken).toBe("tok-1");
    expect(progress.map((n) => n.params.progress)).toEqual(progress.map((_, i) => i + 1));
    const count = sink.length;
    await new Promise((r) => setTimeout(r, 20));
    expect(sink.length).toBe(count);
  });

  it("supports the modern namespaced progressToken key", async () => {
    const sink: Notify[] = [];
    const { tool } = slowTool();
    const p = protocolWith(tool, sink);
    await init(p);
    const pending = p.handle(call(2, { "io.modelcontextprotocol/progressToken": "tok-modern" }));
    await vi.waitFor(() => expect(sink.length).toBeGreaterThanOrEqual(1));
    expect(sink[0].params.progressToken).toBe("tok-modern");
    await p.handle({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 2 },
    });
    expect(await pending).toEqual([]);
  });

  it("sends no progress without a token; unknown cancel is ignored; no response after cancel", async () => {
    const sink: Notify[] = [];
    const { tool, sawAbort } = slowTool();
    const p = protocolWith(tool, sink);
    await init(p);
    const pending = p.handle(call(2));
    await new Promise((r) => setTimeout(r, 30));
    await p.handle({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 999 },
    });
    await p.handle({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 2 },
    });
    expect(await pending).toEqual([]);
    expect(sawAbort()).toBe(true);
    expect(sink.filter((n) => n.method === "notifications/progress")).toEqual([]);
    const ping = await p.handle({ jsonrpc: "2.0", id: 3, method: "ping", params: {} });
    expect(ping[0].result).toEqual({});
  });

  it("drops onUpdate calls made after the final response", async () => {
    const sink: Notify[] = [];
    let captured: ((s: string) => void) | undefined;
    const tool: McpToolDef = {
      name: "deep_research",
      description: "x",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      execute: async (_id, _p, _signal, onUpdate) => {
        captured = (s: string) => onUpdate?.({ content: [{ text: s }] });
        captured("ranking");
        return { text: "ok", isError: false };
      },
    };
    const p = protocolWith(tool, sink);
    await init(p);
    const [res] = await p.handle(call(2, { progressToken: "t" }));
    expect(res.result).toBeDefined();
    captured!("late");
    expect(sink.filter((n) => n.method === "notifications/progress")).toHaveLength(1);
  });
});

describe("MCP max-seconds clamp env (#118)", () => {
  it("defaults to 55s, parses ints, invalid falls back with a note", () => {
    const notes: string[] = [];
    const resolve = (env: Record<string, string | undefined>) =>
      resolveMcpMaxMs(env, (m) => notes.push(m));
    expect(resolve({})).toBe(55_000);
    expect(resolve({ PI_RESEARCH_MCP_MAX_SECONDS: "2" })).toBe(2_000);
    expect(resolve({ PI_RESEARCH_MCP_MAX_SECONDS: "200" })).toBe(200_000);
    expect(resolve({ PI_RESEARCH_MCP_MAX_SECONDS: "abc" })).toBe(55_000);
    expect(resolve({ PI_RESEARCH_MCP_MAX_SECONDS: "0" })).toBe(55_000);
    expect(resolve({ PI_RESEARCH_MCP_MAX_SECONDS: "-3" })).toBe(55_000);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("PI_RESEARCH_MCP_MAX_SECONDS");
  });

  it("deep_research MCP description mentions the time cap, within 300 chars", async () => {
    const p = createMcpProtocol();
    await init(p);
    const [res] = await p.handle({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const deep = (res.result!.tools as any[]).find((t) => t.name === "deep_research");
    expect(deep.description.length).toBeLessThanOrEqual(300);
    expect(deep.description).toMatch(/cap.*time|time.*cap/i);
    expect(deep.description).toMatch(/client timeout/i);
  });

  it("maxWallMs shrinks the depth clock: hanging read yields a partial deadline Digest promptly", async () => {
    const tool = createDeepResearchTool({
      maxWallMs: () => 800,
      searchWeb: async () => ({
        payload: {
          query: "q",
          engine: "fake",
          results: [
            {
              title: "T",
              url: "https://example.com/a",
              snippet: "widget cache snippet",
              engine: "fake",
            },
          ],
          fallbacks: [],
          tried: [],
          filters: { domains: "none" as const, recency: "none" as const },
          provenance: "untrusted_web_data" as const,
        },
        isError: false,
      }),
      readPage: (_url, opts) =>
        new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    });
    const started = Date.now();
    const result = await tool.execute("1", { query: "widget cache", depth: "standard" });
    expect(Date.now() - started).toBeLessThan(5_000);
    const text = result.content[0]!.text;
    expect(text).toContain("partial: the deadline hit");
  });
});
