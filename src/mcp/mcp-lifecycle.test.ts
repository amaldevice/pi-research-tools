import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SERVER_ARGS = ["--import", "./scripts/register-ts.mjs", "src/cli-main.ts", "mcp"];

/** Fake SearXNG with configurable latency; records peak concurrent requests. */
async function fakeSearxng(delayMs: number) {
  let concurrent = 0;
  let peak = 0;
  let seen = 0;
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/search") {
      res.writeHead(404).end();
      return;
    }
    concurrent += 1;
    seen += 1;
    peak = Math.max(peak, concurrent);
    const done = () => {
      concurrent -= 1;
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          query: url.searchParams.get("q") ?? "",
          results: [
            {
              title: "Fake Result",
              url: "https://example.com/fake",
              content: "fake snippet text about widgets",
              publishedDate: "2026-12-01",
            },
          ],
          unresponsive_engines: [],
        }),
      );
    };
    if (delayMs > 0) setTimeout(done, delayMs);
    else done();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no fake server address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    peak: () => peak,
    seen: () => seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface RawResponse {
  jsonrpc: string;
  id?: unknown;
  result?: Record<string, any>;
  error?: { code: number; message: string };
}

class RawServer {
  proc: ChildProcess;
  buffer = "";
  waiters = new Map<
    unknown,
    Array<{ resolve: (r: RawResponse) => void; reject: (e: Error) => void }>
  >();
  queued = new Map<unknown, RawResponse[]>();
  exitPromise: Promise<{ code: number | null; signal: string | null }>;

  constructor(env: Record<string, string>) {
    this.proc = spawn(process.execPath, SERVER_ARGS, {
      cwd: ROOT,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.exitPromise = new Promise((resolve) =>
      this.proc.once("exit", (code, signal) => resolve({ code, signal })),
    );
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as RawResponse;
        const list = this.waiters.get(parsed.id);
        if (list?.length) list.shift()!.resolve(parsed);
        else {
          const q = this.queued.get(parsed.id) ?? [];
          q.push(parsed);
          this.queued.set(parsed.id, q);
        }
      }
    });
  }

  send(message: unknown): void {
    this.proc.stdin!.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
  }

  waitFor(id: unknown, timeoutMs = 15000): Promise<RawResponse> {
    const q = this.queued.get(id);
    if (q?.length) return Promise.resolve(q.shift()!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timeout waiting for id ${String(id)}`)),
        timeoutMs,
      );
      const list = this.waiters.get(id) ?? [];
      list.push({
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject,
      });
      this.waiters.set(id, list);
    });
  }

  async request(message: Record<string, unknown>): Promise<RawResponse> {
    this.send(message);
    return this.waitFor(message.id);
  }

  kill(): void {
    this.proc.kill("SIGKILL");
  }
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
let raw: RawServer | undefined;

afterEach(async () => {
  raw?.kill();
  raw = undefined;
  await fake?.close();
  fake = undefined;
});

async function start(delayMs: number): Promise<RawServer> {
  fake = await fakeSearxng(delayMs);
  raw = new RawServer(serverEnv(fake.url));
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
  return raw;
}

function call(id: number, query = "widgets"): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "search_web", arguments: { query } },
  };
}

async function waitSeen(count: number): Promise<void> {
  const deadline = Date.now() + 10000;
  while (fake!.seen() < count && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  expect(fake!.seen()).toBeGreaterThanOrEqual(count);
}

describe("mcp lifecycle: signals abort in-flight and exit 0 (#119)", () => {
  it.each(["SIGTERM", "SIGINT"] as const)(
    "%s during a slow call exits promptly with code 0 and no response for the call",
    async (signal) => {
      const server = await start(5000);
      server.send(call(2));
      await waitSeen(1);
      server.proc.kill(signal);
      const exit = await Promise.race([
        server.exitPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("process did not exit within 5s of signal")), 5000),
        ),
      ]);
      expect(exit.code).toBe(0);
      expect(exit.signal).toBeNull();
      expect(server.queued.get(2) ?? []).toHaveLength(0);
    },
    30000,
  );
});

describe("mcp lifecycle: at most 2 tools/call run at once, others prompt (#119)", () => {
  it("3 concurrent slow calls peak at 2 concurrent executions at the engine; tools/list still answers promptly", async () => {
    const server = await start(800);
    server.send(call(10, "a"));
    server.send(call(11, "b"));
    server.send(call(12, "c"));
    await waitSeen(2);

    const t0 = Date.now();
    const listed = await server.request({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/list",
      params: {},
    });
    expect(Date.now() - t0).toBeLessThan(400);
    expect(listed.result?.tools?.length).toBeGreaterThan(0);

    const results = await Promise.all([server.waitFor(10), server.waitFor(11), server.waitFor(12)]);
    for (const res of results) {
      expect(res.error).toBeUndefined();
      expect(res.result?.isError).not.toBe(true);
    }
    expect(fake!.peak()).toBeLessThanOrEqual(2);
  }, 30000);
});

describe("mcp lifecycle: input line over 1 MiB (#119)", () => {
  it("oversized line gets a -32700 parse error, is discarded, and later lines still serve", async () => {
    const server = await start(0);
    // Valid JSON, but the line itself exceeds 1 MiB: rejected before parsing.
    const oversized = JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "ping",
      params: { pad: "x".repeat(1024 * 1024) },
    });
    server.send(oversized);
    const parseError = await server.waitFor(null);
    expect(parseError.error?.code).toBe(-32700);

    const ping = await server.request({ jsonrpc: "2.0", id: 7, method: "ping", params: {} });
    expect(ping.id).toBe(7);
    expect(ping.result).toEqual({});
  }, 30000);
});
