import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { Client as V1Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as V1Transport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client as V2Client } from "@modelcontextprotocol/client";
import { StdioClientTransport as V2Transport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SERVER_ARGS = ["--import", "./scripts/register-ts.mjs", "src/cli-main.ts", "mcp"];
const CORE_FIVE = ["search_web", "fetch_page", "deep_research", "academic_search", "paper_detail"];

async function fakeSearxng(
  status = 200,
  resultUrl = "https://example.com/fake",
  delayMs = 0,
): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (delayMs > 0) {
      const timer = setTimeout(() => respond(), delayMs);
      res.on("close", () => clearTimeout(timer));
      const respond = () => handle(req, res);
      return;
    }
    handle(req, res);
  });
  function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/search") {
      res.writeHead(404).end();
      return;
    }
    if (status !== 200) {
      res.writeHead(status, { "content-type": "text/plain" }).end("boom");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        query: url.searchParams.get("q") ?? "",
        results: [
          {
            title: "Fake Result",
            url: resultUrl,
            content: "fake snippet text about widgets",
            publishedDate: "2026-12-01",
          },
        ],
        unresponsive_engines: [],
      }),
    );
  }
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no fake server address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function serverEnv(searxngUrl: string): Record<string, string> {
  return {
    ...process.env,
    SEARXNG_URL: searxngUrl,
    WEB_SEARCH_ENGINES: "searxng",
    EXA_API_KEY: "",
    TAVILY_API_KEY: "",
    PARALLEL_API_KEY: "",
    TINYFISH_API_KEY: "",
  } as Record<string, string>;
}

let fake: Awaited<ReturnType<typeof fakeSearxng>> | undefined;
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (closers.length) await closers.pop()?.();
  await fake?.close();
  fake = undefined;
});

async function startFake(status = 200, resultUrl?: string, delayMs = 0) {
  fake = await fakeSearxng(status, resultUrl, delayMs);
  return fake.url;
}

describe("pi-research mcp via official SDK clients (#116)", () => {
  it("v1 (legacy era): lists search_web, calls it offline against fake SearXNG, one channel", async () => {
    const url = await startFake();
    const transport = new V1Transport({
      command: process.execPath,
      args: SERVER_ARGS,
      cwd: ROOT,
      env: serverEnv(url),
      stderr: "pipe",
    });
    const client = new V1Client({ name: "test-v1", version: "1.0.0" });
    closers.push(async () => {
      await client.close().catch(() => undefined);
    });
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(CORE_FIVE);
    expect(tools[0].description!.length).toBeLessThanOrEqual(300);
    expect(tools[0].inputSchema.type).toBe("object");
    expect(tools[0].inputSchema.required).toContain("query");

    const result = await client.callTool({ name: "search_web", arguments: { query: "widgets" } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(text).toContain("Fake Result");
    expect(text).toContain("fake snippet text");
  }, 30000);

  it("v1: a tool failure is a normal isError result, not a protocol error", async () => {
    const url = await startFake(500);
    const transport = new V1Transport({
      command: process.execPath,
      args: SERVER_ARGS,
      cwd: ROOT,
      env: serverEnv(url),
      stderr: "pipe",
    });
    const client = new V1Client({ name: "test-v1", version: "1.0.0" });
    closers.push(async () => {
      await client.close().catch(() => undefined);
    });
    await client.connect(transport);
    const result = await client.callTool({ name: "search_web", arguments: { query: "widgets" } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect((result.content as Array<{ text: string }>)[0].text.length).toBeGreaterThan(0);
  }, 30000);

  it("v2 (modern era, pinned 2026-07-28): lists and calls search_web, one channel", async () => {
    const url = await startFake();
    const transport = new V2Transport({
      command: process.execPath,
      args: SERVER_ARGS,
      cwd: ROOT,
      env: serverEnv(url),
      stderr: "pipe",
    });
    const client = new V2Client(
      { name: "test-v2", version: "1.0.0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    closers.push(async () => {
      await client.close().catch(() => undefined);
    });
    await client.connect(transport);

    const listed = await client.listTools();
    const tools = listed.tools;
    expect(tools.map((t) => t.name)).toEqual(CORE_FIVE);
    expect(tools[0].description!.length).toBeLessThanOrEqual(300);

    const result = await client.callTool({
      name: "search_web",
      arguments: { query: "widgets" },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("Fake Result");
  }, 30000);
});

// --- raw transcript driver -------------------------------------------------

interface RawResponse {
  jsonrpc: string;
  id?: unknown;
  result?: Record<string, any>;
  error?: { code: number; message: string; data?: any };
}

class RawServer {
  proc: ChildProcess;
  buffer = "";
  stderr = "";
  lines: string[] = [];
  waiters: Array<{ resolve: (r: RawResponse) => void }> = [];
  queued: RawResponse[] = [];

  constructor(env: Record<string, string>, args: string[] = SERVER_ARGS) {
    this.proc = spawn(process.execPath, args, {
      cwd: ROOT,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stderr!.setEncoding("utf8");
    this.proc.stderr!.on("data", (chunk: string) => (this.stderr += chunk));
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        this.lines.push(line);
        const parsed = JSON.parse(line) as RawResponse;
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(parsed);
        else this.queued.push(parsed);
      }
    });
  }

  send(message: unknown): void {
    this.proc.stdin!.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
  }

  next(): Promise<RawResponse> {
    const queued = this.queued.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout waiting for response")), 15000);
      this.waiters.push({
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      });
    });
  }

  async request(message: unknown): Promise<RawResponse> {
    this.send(message);
    return this.next();
  }

  async closeStdin(): Promise<number> {
    this.proc.stdin!.end();
    return new Promise((resolve) => this.proc.once("exit", (code) => resolve(code ?? -1)));
  }

  kill(): void {
    this.proc.kill("SIGKILL");
  }
}

async function startRaw(
  status = 200,
  opts: {
    args?: string[];
    resultUrl?: string;
    extraEnv?: Record<string, string>;
    delayMs?: number;
  } = {},
) {
  const url = await startFake(status, opts.resultUrl, opts.delayMs);
  const raw = new RawServer({ ...serverEnv(url), ...opts.extraEnv }, opts.args);
  closers.push(() => raw.kill());
  return raw;
}

async function initialize(raw: RawServer) {
  return raw.request({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "raw", version: "1" },
    },
  });
}

async function callRaw(raw: RawServer, id: number, name: string, args: Record<string, unknown>) {
  return raw.request({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

function toolNamesOf(res: RawResponse): string[] {
  const tools = res.result?.tools as Array<Record<string, any>> | undefined;
  return (tools ?? []).map((t) => t.name as string);
}

function contentTextOf(res: RawResponse): string {
  const content = res.result?.content as Array<{ text: string }> | undefined;
  return content?.[0]?.text ?? "";
}

/** Dead-proxy env: provider fetches fail fast offline (Node >=24 NODE_USE_ENV_PROXY). */
const DEAD_PROXY_ENV = {
  HTTPS_PROXY: "http://127.0.0.1:9",
  HTTP_PROXY: "http://127.0.0.1:9",
  NODE_USE_ENV_PROXY: "1",
  NO_PROXY: "127.0.0.1,localhost",
};

const MODERN_META = {
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "raw", version: "1" },
  },
};

describe("pi-research mcp raw transcripts (#116)", () => {
  it("legacy initialize echoes a supported version, else falls back to 2025-11-25; tools-only capability, no instructions", async () => {
    for (const version of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
      const raw = await startRaw();
      const res = await raw.request({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: version,
          capabilities: {},
          clientInfo: { name: "raw", version: "1" },
        },
      });
      expect(res.result?.protocolVersion).toBe(version);
      expect(res.result?.capabilities).toEqual({ tools: {} });
      expect(res.result?.instructions).toBeUndefined();
      expect(res.result?.serverInfo?.name).toBe("pi-research");
      raw.kill();
      closers.pop();
    }
    const raw = await startRaw();
    const res = await raw.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "1999-01-01",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    expect(res.result?.protocolVersion).toBe("2025-11-25");
  }, 60000);

  it("legacy ping answers {}, notifications/initialized gets no response, stdout is protocol only", async () => {
    const raw = await startRaw();
    await raw.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    raw.send({
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {},
    });
    const ping = await raw.request({ jsonrpc: "2.0", id: 2, method: "ping", params: {} });
    expect(ping.id).toBe(2);
    expect(ping.result).toEqual({});
    for (const line of raw.lines) expect(() => JSON.parse(line)).not.toThrow();
  }, 30000);

  it("unknown method is -32601, bad JSON is a parse error, unknown tool and invalid args are -32602", async () => {
    const raw = await startRaw();
    await raw.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });

    const unknown = await raw.request({ jsonrpc: "2.0", id: 2, method: "nope/nope", params: {} });
    expect(unknown.error?.code).toBe(-32601);

    const parse = await raw.request("{not json");
    expect(parse.error?.code).toBe(-32700);
    expect(parse.id).toBeNull();

    const unknownTool = await raw.request({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "nope", arguments: {} },
    });
    expect(unknownTool.error?.code).toBe(-32602);

    const missingQuery = await raw.request({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "search_web", arguments: {} },
    });
    expect(missingQuery.error?.code).toBe(-32602);

    const wrongType = await raw.request({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "search_web", arguments: { query: 42 } },
    });
    expect(wrongType.error?.code).toBe(-32602);

    const badEnum = await raw.request({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "search_web", arguments: { query: "q", engine: "nope" } },
    });
    expect(badEnum.error?.code).toBe(-32602);
  }, 30000);

  it("modern server/discover returns supportedVersions/capabilities/serverInfo and requires _meta on later requests", async () => {
    const raw = await startRaw();
    const discover = await raw.request({
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: MODERN_META,
    });
    expect(discover.error).toBeUndefined();
    expect(discover.result?.supportedVersions).toContain("2026-07-28");
    expect(discover.result?.capabilities).toEqual({ tools: {} });
    expect(discover.result?._meta?.serverInfo?.name).toBe("pi-research");
    expect(discover.result?.resultType).toBe("complete");

    const noMeta = await raw.request({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(noMeta.error?.code).toBe(-32602);

    const listed = await raw.request({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: MODERN_META,
    });
    expect(listed.result?.resultType).toBe("complete");
    expect(listed.result?.tools?.map((t: any) => t.name)).toEqual(CORE_FIVE);
  }, 30000);

  it("modern unsupported version is -32022 naming supported and requested; initialize after modern pin is -32022", async () => {
    const raw = await startRaw();
    await raw.request({ jsonrpc: "2.0", id: 1, method: "server/discover", params: MODERN_META });

    const bad = await raw.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "1900-01-01",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    });
    expect(bad.error?.code).toBe(-32022);
    expect(bad.error?.data?.supported).toContain("2026-07-28");
    expect(bad.error?.data?.requested).toBe("1900-01-01");

    const init = await raw.request({
      jsonrpc: "2.0",
      id: 3,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    expect(init.error?.code).toBe(-32022);
  }, 30000);

  it("server/discover on a legacy-pinned process is -32601", async () => {
    const raw = await startRaw();
    await raw.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    const discover = await raw.request({
      jsonrpc: "2.0",
      id: 2,
      method: "server/discover",
      params: MODERN_META,
    });
    expect(discover.error?.code).toBe(-32601);
  }, 30000);

  it("stdin close exits the process", async () => {
    const raw = await startRaw();
    await raw.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    const exitCode = await Promise.race([
      raw.closeStdin(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("process did not exit on stdin close")), 10000),
      ),
    ]);
    expect(exitCode).toBe(0);
    closers.pop();
  }, 30000);

  it("default tools/list is the core five; --tools all adds download_paper (6+ tools, 10 total)", async () => {
    const raw = await startRaw();
    await initialize(raw);
    const listed = await raw.request({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = listed.result?.tools as Array<Record<string, any>>;
    expect(tools.map((t) => t.name)).toEqual(CORE_FIVE);
    expect(JSON.stringify(tools).length).toBeLessThan(4500);
    raw.kill();
    closers.pop();

    const rawAll = await startRaw(200, { args: [...SERVER_ARGS, "--tools", "all"] });
    await initialize(rawAll);
    const listedAll = await rawAll.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    const allNames = toolNamesOf(listedAll);
    expect(allNames).toHaveLength(10);
    expect(allNames).toContain("download_paper");
    expect(allNames).toContain("cite");
    expect(allNames).toContain("snowball");
  }, 30000);

  it("--tools download_paper alone exposes just it; --tools core,cite,snowball widens the core", async () => {
    const raw = await startRaw(200, { args: [...SERVER_ARGS, "--tools=download_paper"] });
    await initialize(raw);
    const listed = await raw.request({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(toolNamesOf(listed)).toEqual(["download_paper"]);
    raw.kill();
    closers.pop();

    const rawGroups = await startRaw(200, {
      args: [...SERVER_ARGS, "--tools", "core,cite,snowball"],
    });
    await initialize(rawGroups);
    const listedGroups = await rawGroups.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    expect(toolNamesOf(listedGroups)).toEqual([...CORE_FIVE, "cite", "snowball"]);
  }, 30000);

  it("unknown --tools value is a startup error: nonzero exit, stderr mentions it, no protocol output", async () => {
    const proc = spawn(process.execPath, [...SERVER_ARGS, "--tools", "bogus"], {
      cwd: ROOT,
      env: serverEnv("http://127.0.0.1:9"),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout!.setEncoding("utf8");
    proc.stderr!.setEncoding("utf8");
    proc.stdout!.on("data", (c: string) => (stdout += c));
    proc.stderr!.on("data", (c: string) => (stderr += c));
    const code = await new Promise<number>((resolve) => proc.once("exit", (c) => resolve(c ?? -1)));
    expect(code).not.toBe(0);
    expect(stderr).toContain("bogus");
    expect(stdout).toBe("");
  }, 30000);

  it("spawned: fetch_page to a loopback URL is an isError result (address blocked), one channel", async () => {
    const raw = await startRaw();
    await initialize(raw);
    const res = await callRaw(raw, 2, "fetch_page", { url: "http://127.0.0.1:9/page" });
    expect(res.error).toBeUndefined();
    expect(res.result?.structuredContent).toBeUndefined();
    expect(res.result?.isError).toBe(true);
    const text = contentTextOf(res);
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(32_000);
  }, 30000);

  it("spawned: deep_research against fake SearXNG with a blocked loopback page returns one-channel Digest-shaped output", async () => {
    const raw = await startRaw(200, { resultUrl: "http://127.0.0.1:9/page" });
    await initialize(raw);
    const res = await callRaw(raw, 2, "deep_research", { query: "widget cache" });
    expect(res.error).toBeUndefined();
    expect(res.result?.structuredContent).toBeUndefined();
    expect(typeof res.result?.isError).toBe("boolean");
    const text = contentTextOf(res);
    expect(text.length).toBeLessThanOrEqual(32_000);
  }, 60000);

  it("spawned: academic_search and paper_detail execute offline via dead-proxy env (isError path, one channel)", async () => {
    const raw = await startRaw(200, { extraEnv: DEAD_PROXY_ENV });
    await initialize(raw);
    const academic = await callRaw(raw, 2, "academic_search", {
      query: "widgets",
      provider: "crossref",
    });
    expect(academic.error).toBeUndefined();
    expect(academic.result?.structuredContent).toBeUndefined();
    expect(typeof academic.result?.isError).toBe("boolean");
    expect(contentTextOf(academic).length).toBeLessThanOrEqual(32_000);

    const detail = await callRaw(raw, 3, "paper_detail", { id: "10.1234/abc" });
    expect(detail.error).toBeUndefined();
    expect(detail.result?.structuredContent).toBeUndefined();
    expect(typeof detail.result?.isError).toBe("boolean");
    expect(contentTextOf(detail).length).toBeLessThanOrEqual(32_000);
  }, 60000);
});

// --- #118 progress / cancel / clamp through the spawned process -----------

function parsedLines(raw: RawServer): Array<Record<string, any>> {
  return raw.lines.map((l) => JSON.parse(l) as Record<string, any>);
}

async function waitForLine(
  raw: RawServer,
  pred: (m: Record<string, any>) => boolean,
  timeoutMs = 20_000,
): Promise<Record<string, any>> {
  const start = Date.now();
  for (;;) {
    const hit = parsedLines(raw).find(pred);
    if (hit) return hit;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout; lines=${raw.lines.join("\n")}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function viWaitFor(fn: () => void): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      fn();
      return;
    } catch (e) {
      if (Date.now() - start > 10_000) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

describe("pi-research mcp progress/cancel/clamp (#118)", () => {
  it("raw legacy: progress in order with token, monotonic, none after; none without token", async () => {
    const raw = await startRaw(200, { resultUrl: "http://127.0.0.1:9/page" });
    await initialize(raw);
    raw.send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "deep_research",
        arguments: { query: "widget cache", depth: "quick" },
        _meta: { progressToken: "tok-raw" },
      },
    });
    await waitForLine(raw, (m) => m.id === 10);
    const messages = parsedLines(raw);
    const progress = messages.filter((m) => m.method === "notifications/progress");
    expect(progress.length).toBeGreaterThanOrEqual(3);
    for (const p of progress) expect(p.params.progressToken).toBe("tok-raw");
    const values = progress.map((p) => p.params.progress as number);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(new Set(values).size).toBe(values.length);
    const texts = progress.map((p) => String(p.params.message ?? ""));
    expect(texts.some((t) => t.startsWith("searching"))).toBe(true);
    expect(texts.some((t) => t.startsWith("reading"))).toBe(true);
    expect(texts.some((t) => t.startsWith("ranking"))).toBe(true);
    expect(texts.findIndex((t) => t.startsWith("reading"))).toBeGreaterThan(
      texts.findIndex((t) => t.startsWith("searching")),
    );
    expect(texts.findIndex((t) => t.startsWith("ranking"))).toBeGreaterThan(
      texts.findIndex((t) => t.startsWith("reading")),
    );
    const respIdx = messages.findIndex((m) => m.id === 10);
    expect(
      messages.slice(respIdx + 1).filter((m) => m.method === "notifications/progress"),
    ).toEqual([]);

    const raw2 = await startRaw(200, { resultUrl: "http://127.0.0.1:9/page" });
    await initialize(raw2);
    await callRaw(raw2, 2, "deep_research", { query: "widget cache", depth: "quick" });
    await new Promise((r) => setTimeout(r, 300));
    expect(parsedLines(raw2).filter((m) => m.method === "notifications/progress")).toEqual([]);
  }, 90000);

  it("SDK v1 onProgress receives deep_research progress in order", async () => {
    const url = await startFake(200, "http://127.0.0.1:9/page");
    const transport = new V1Transport({
      command: process.execPath,
      args: SERVER_ARGS,
      cwd: ROOT,
      env: serverEnv(url),
      stderr: "pipe",
    });
    const client = new V1Client({ name: "test-v1-progress", version: "1.0.0" });
    closers.push(async () => {
      await client.close().catch(() => undefined);
    });
    await client.connect(transport);
    const seen: Array<{ progress: number; message?: string }> = [];
    const result = await client.callTool(
      { name: "deep_research", arguments: { query: "widget cache", depth: "quick" } },
      undefined,
      {
        onprogress: (p: { progress: number; total?: number; message?: string }) => {
          seen.push(p);
        },
      },
    );
    // Blocked loopback page: nothing gathered, so the Digest may be isError —
    // progress delivery is what this test pins.
    expect(typeof result.isError).toBe("boolean");
    expect(seen.length).toBeGreaterThanOrEqual(3);
    const values = seen.map((s) => s.progress);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(seen.some((s) => String(s.message).startsWith("searching"))).toBe(true);
    expect(seen.some((s) => String(s.message).startsWith("ranking"))).toBe(true);
  }, 60000);

  it("raw: cancelled stops a slow call, no response, process responsive; unknown id ignored", async () => {
    const raw = await startRaw(200, { resultUrl: "http://127.0.0.1:9/page", delayMs: 8_000 });
    await initialize(raw);
    raw.send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "deep_research", arguments: { query: "widget cache" } },
    });
    await new Promise((r) => setTimeout(r, 400));
    raw.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999 } });
    raw.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 10 } });
    raw.send({ jsonrpc: "2.0", id: 11, method: "ping", params: {} });
    const ping = await waitForLine(raw, (m) => m.id === 11, 15_000);
    expect(ping.result).toEqual({});
    await new Promise((r) => setTimeout(r, 1_500));
    expect(parsedLines(raw).filter((m) => m.id === 10)).toEqual([]);
  }, 60000);

  it("raw: cancelling a queued call (#119 semaphore) never runs it and releases the queue", async () => {
    const raw = await startRaw(200, { resultUrl: "http://127.0.0.1:9/page", delayMs: 6_000 });
    await initialize(raw);
    for (const id of [10, 11, 12]) {
      raw.send({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "deep_research", arguments: { query: "widget cache" } },
      });
    }
    await new Promise((r) => setTimeout(r, 400));
    // 10/11 hold the two slots; 12 is queued. Cancel the queued one, then free the slots.
    raw.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 12 } });
    raw.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 10 } });
    raw.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 11 } });
    raw.send({ jsonrpc: "2.0", id: 13, method: "ping", params: {} });
    await waitForLine(raw, (m) => m.id === 13, 15_000);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(parsedLines(raw).filter((m) => m.id === 12)).toEqual([]);
    expect(parsedLines(raw).filter((m) => m.id === 10 || m.id === 11)).toEqual([]);
  }, 60000);

  it("raw clamp=2 bounds a slow standard call; invalid env notes and defaults", async () => {
    const raw = await startRaw(200, {
      resultUrl: "http://127.0.0.1:9/page",
      delayMs: 10_000,
      extraEnv: { PI_RESEARCH_MCP_MAX_SECONDS: "2" },
    });
    await initialize(raw);
    const started = Date.now();
    const res = await callRaw(raw, 2, "deep_research", {
      query: "widget cache",
      depth: "standard",
    });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(res.error).toBeUndefined();
    expect(contentTextOf(res)).toContain("partial:");

    const rawBad = await startRaw(200, {
      resultUrl: "http://127.0.0.1:9/page",
      extraEnv: { PI_RESEARCH_MCP_MAX_SECONDS: "abc" },
    });
    await initialize(rawBad);
    await callRaw(rawBad, 2, "deep_research", { query: "widget cache", depth: "quick" });
    await viWaitFor(() => expect(rawBad.stderr).toContain("PI_RESEARCH_MCP_MAX_SECONDS"));
  }, 90000);

  it("raw clamp=200: fast deep finishes unpartialled", async () => {
    const raw = await startRaw(200, {
      resultUrl: "http://127.0.0.1:9/page",
      extraEnv: { PI_RESEARCH_MCP_MAX_SECONDS: "200" },
    });
    await initialize(raw);
    const res = await callRaw(raw, 2, "deep_research", { query: "widget cache", depth: "deep" });
    expect(res.error).toBeUndefined();
    expect(contentTextOf(res)).not.toContain("partial:");
  }, 90000);

  it("raw modern: _meta.progressToken on modern connection emits progress", async () => {
    const raw = await startRaw(200, { resultUrl: "http://127.0.0.1:9/page" });
    await raw.request({ jsonrpc: "2.0", id: 1, method: "server/discover", params: MODERN_META });
    raw.send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "deep_research",
        arguments: { query: "widget cache", depth: "quick" },
        _meta: { ...MODERN_META._meta, progressToken: "tok-modern-raw" },
      },
    });
    await waitForLine(raw, (m) => m.id === 10);
    const progress = parsedLines(raw).filter((m) => m.method === "notifications/progress");
    expect(progress.length).toBeGreaterThanOrEqual(3);
    for (const p of progress) expect(p.params.progressToken).toBe("tok-modern-raw");
  }, 60000);
});
