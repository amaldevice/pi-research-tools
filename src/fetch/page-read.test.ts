import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFullTextPage } from "./page-read.js";

const HUGE_TEXT = "y".repeat(100_050);
const SHORT = "Maisie the cat sat on the mat and watched the rain fall outside. ".repeat(10);

let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const send = (body: string, type = "text/plain") => {
      res.writeHead(200, { "content-type": type });
      res.end(body);
    };
    switch (path) {
      case "/text":
        return send(SHORT);
      case "/huge":
        return send(HUGE_TEXT);
      case "/html":
        return send(
          `<!doctype html><html><head><title>Widget Reference</title></head><body><main><h1>Widget Reference</h1><p>${SHORT}</p></main></body></html>`,
          "text/html; charset=utf-8",
        );
      case "/slow": {
        const timer = setTimeout(() => {
          if (!res.destroyed) send(SHORT);
        }, 2000);
        timer.unref();
        req.on("close", () => clearTimeout(timer));
        return;
      }
      default:
        res.writeHead(404, { "content-type": "text/plain" });
        return res.end("unknown");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) throw new Error("no server address");
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const allowLoopback = { isBlockedAddress: () => false };

describe("readFullTextPage", () => {
  it("returns the whole extracted text even when longer than the fetch_page maximum (100,000)", async () => {
    const page = await readFullTextPage(`${base}/huge`, allowLoopback);
    expect(page.text).toBe(HUGE_TEXT);
    expect(page.text.length).toBeGreaterThan(100_000);
    expect(page.title).toBe("");
    expect(page.contentType).toBe("text/plain");
    expect(page.finalUrl).toBe(`${base}/huge`);
  });

  it("returns title, text, contentType and finalUrl for HTML", async () => {
    const page = await readFullTextPage(`${base}/html`, allowLoopback);
    expect(page.title).toBe("Widget Reference");
    expect(page.contentType).toBe("text/html");
    expect(page.finalUrl).toBe(`${base}/html`);
    expect(page.text).toContain("Maisie the cat sat on the mat");
  });

  it("honours the default blocked-address check (loopback blocked before connecting)", async () => {
    await expect(readFullTextPage(`${base}/text`)).rejects.toThrowError(/blocked/i);
  });

  it("accepts a shorter per-call deadline", async () => {
    await expect(
      readFullTextPage(`${base}/slow`, { ...allowLoopback, timeoutMs: 100 }),
    ).rejects.toThrowError(/timed out/i);
  });

  it("honours cancellation", async () => {
    const controller = new AbortController();
    const pending = readFullTextPage(`${base}/slow`, {
      ...allowLoopback,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrowError(/cancel|abort/i);
  });
});
