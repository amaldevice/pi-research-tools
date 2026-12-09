import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpProtocol, type McpToolDef } from "./protocol.js";
import {
  capResultText,
  createMcpProtocol,
  createMcpTools,
  resolveMcpMaxMs,
  runMcpStdio,
} from "./server.js";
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

describe("MCP generic clamp for every call (F2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("non-deep call gets a normal isError cap result at the deadline, not a silent drop", async () => {
    const sink: Notify[] = [];
    let sawReason: unknown;
    const tool: McpToolDef = {
      name: "fetch_page",
      description: "x",
      inputSchema: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
      // Ignores its signal and resolves after 5s: the clamp must still answer at ~1s.
      execute: (_id, _p, signal) =>
        new Promise((resolve) => {
          signal?.addEventListener("abort", () => {
            sawReason = signal.reason;
          });
          setTimeout(() => resolve({ text: "late", isError: false }), 5_000).unref?.();
        }),
    };
    const p = protocolWith(tool, sink);
    await init(p);
    const started = Date.now();
    const [res] = await p.handle(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "fetch_page", arguments: { url: "http://127.0.0.1:9/slow" } },
      },
      undefined,
      { clampDeadline: Date.now() + 1_000, clampMs: 1_000 },
    );
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(res.result?.isError).toBe(true);
    const text = (res.result!.content as Array<{ text: string }>)[0].text;
    expect(text).toContain("Timed out: server time cap (1s) reached");
    expect(sawReason).toBe("clamp");
  }, 15_000);

  it("queued deep call gets only the remaining budget measured from arrival", async () => {
    vi.stubEnv("PI_RESEARCH_MCP_MAX_SECONDS", "2");
    const slow: McpToolDef = {
      name: "search_web",
      description: "x",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      execute: () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ text: "slow ok", isError: false }), 1_500),
        ),
    };
    const deep = createDeepResearchTool({
      searchWeb: async () => ({
        payload: {
          query: "q",
          engine: "fake",
          results: [
            { title: "T", url: "https://example.com/a", snippet: "widget cache", engine: "fake" },
          ],
          fallbacks: [],
          tried: [],
          filters: { domains: "none" as const, recency: "none" as const },
          provenance: "untrusted_web_data" as const,
        },
        isError: false,
      }),
      readPage: (_url: string, opts?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    } as never);
    const [deepDef] = createMcpTools(["deep_research"], { deepResearchTool: deep });
    const protocol = new McpProtocol([slow, deepDef], { name: "t", version: "1" });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      lines.push(chunk);
    });
    const served = runMcpStdio(input, output, protocol);
    const send = (m: unknown) => input.write(`${JSON.stringify(m)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    });
    const t0 = Date.now();
    send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "search_web", arguments: { query: "a" } },
    });
    send({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "search_web", arguments: { query: "b" } },
    });
    send({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "deep_research", arguments: { query: "widget cache" } },
    });
    const waitForId = async (id: number) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const joined = lines.join("");
        const hit = joined
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, any>)
          .find((m) => m.id === id);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no response for id ${id}; lines=${lines.join("")}`);
    };
    const deepRes = await waitForId(12);
    const elapsed = Date.now() - t0;
    input.end();
    await served;
    // Slots busy ~1.5s of the 2s clamp: the deep call had ~0.5s left, so its
    // partial Digest lands well under a fresh 2s budget from execute start.
    expect(elapsed).toBeLessThan(3_500);
    // Nothing gathered before the deadline, so the partial Digest is an error
    // result (existing outcome rule) — the point is it landed at arrival+2s.
    expect(deepRes.result?.isError).toBe(true);
    expect(deepRes.result?.content?.[0]?.text ?? "").toContain("partial: the deadline hit");
  }, 15_000);
});

describe("MCP 32k truncation is boundary-aware (F3)", () => {
  it("multi-line text is cut at a line boundary with the marker, within cap", () => {
    const text = Array.from({ length: 4_000 }, (_, i) => `line ${i} has some words in it`).join(
      "\n",
    );
    const capped = capResultText(text);
    expect(capped.length).toBeLessThanOrEqual(32_000);
    expect(capped).toContain("[truncated to fit the MCP result cap]");
    const body = capped.split("\n[truncated")[0];
    const lastLine = body.split("\n").at(-1)!;
    expect(lastLine).toMatch(/^line \d+ has some words in it$/);
  });

  it("single-line text is cut at a sentence boundary when one exists", () => {
    const text = Array.from({ length: 2_000 }, (_, i) => `Sentence number ${i} ends here.`).join(
      " ",
    );
    const capped = capResultText(text);
    expect(capped.length).toBeLessThanOrEqual(32_000);
    const body = capped.split("\n[truncated")[0];
    expect(body.endsWith(".")).toBe(true);
    expect(body).not.toMatch(/\d$/);
  });

  it("text within the cap is unchanged", () => {
    expect(capResultText("short")).toBe("short");
  });
});

describe("SERVER_INFO version (F12)", () => {
  it("reports the package.json version", async () => {
    const pkg = (await import("../../package.json", { with: { type: "json" } })).default as {
      version: string;
    };
    const p = createMcpProtocol();
    const [res] = await p.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    });
    expect((res.result!.serverInfo as { version: string }).version).toBe(pkg.version);
  });
});
