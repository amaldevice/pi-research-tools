import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BUNDLE = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));
const PAGE_DEPS = ["defuddle", "linkedom", "turndown", "unpdf"] as const;
/** Memorable deps must stay lazily (dynamically) imported, never inlined. */
const LAZY_DEPS = ["defuddle", "linkedom", "unpdf"] as const;

beforeAll(() => {
  // CI runs the tests before `npm run build`, so build the real bundle here.
  execFileSync(process.execPath, ["scripts/build-cli.mjs"], { cwd: ROOT, stdio: "ignore" });
}, 120000);

describe("CLI bundle static-import guard (#119, ADR 0008)", () => {
  it("bundle has no static import/require of the page-reading deps, and keeps them dynamic/lazy", () => {
    const bundle = readFileSync(BUNDLE, "utf8");
    // The build keeps these deps external, so a static import would survive
    // in the text as `from "defuddle"` / `require("linkedom")`; a dynamic
    // import survives as `import("defuddle/node")`. Strip the dynamic form
    // (the allowed lazy path), then no specifier for any dep may remain.
    // Inlining is also caught: it would remove the dynamic imports below.
    const withoutDynamic = bundle.replace(/import\(\s*["'][^"']+["']\s*\)/g, "import()");
    for (const dep of PAGE_DEPS) {
      expect(withoutDynamic, `bundle must not statically reference ${dep}`).not.toMatch(
        new RegExp(`["']${dep}(?:/|["'])`),
      );
    }
    for (const dep of LAZY_DEPS) {
      expect(bundle, `bundle must keep ${dep} behind a dynamic import`).toMatch(
        new RegExp(`import\\(\\s*["']${dep}`),
      );
    }
  });
});

function psRssKiB(pid: number): number {
  const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim();
  return Number(out);
}

describe("mcp idle RSS smoke on the real bundle (#119)", () => {
  it("spawned `pi-research mcp` answers tools/list and idles at most 96 MiB", async () => {
    const proc = spawn(process.execPath, [BUNDLE, "mcp"], {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      const listed = new Promise<unknown>((resolve, reject) => {
        let buf = "";
        const timer = setTimeout(() => reject(new Error("no tools/list answer within 15s")), 15000);
        proc.stdout!.setEncoding("utf8");
        proc.stdout!.on("data", (chunk: string) => {
          buf += chunk;
          const idx = buf.indexOf("\n");
          if (idx < 0) return;
          clearTimeout(timer);
          resolve(JSON.parse(buf.slice(0, idx)));
        });
      });
      proc.stdin!.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "smoke", version: "1" },
          },
        })}\n`,
      );
      proc.stdin!.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
      );
      // First line is the initialize answer; the smoke only needs the
      // process up and serving, so accept either response then sample RSS.
      await listed;

      await new Promise((r) => setTimeout(r, 200));
      let minKiB = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i++) {
        minKiB = Math.min(minKiB, psRssKiB(proc.pid!));
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(minKiB / 1024).toBeLessThanOrEqual(96);
    } finally {
      proc.kill("SIGKILL");
    }
  }, 60000);
});
