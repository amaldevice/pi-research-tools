#!/usr/bin/env node
// Measures what a resident stdio MCP server costs: idle RSS, idle CPU and
// startup time to the first tools/list answer (docs/research/mcp-footprint.md,
// ticket #98). Nothing here touches the repo's package.json or src/.
//
// Variants (each is a child `node` process the script spawns and talks to):
//   a        bare node, only keeps the event loop alive
//   b        hand-rolled newline-delimited JSON-RPC stdio loop
//   c        b replaced by @modelcontextprotocol/sdk (McpServer + stdio transport)
//   d-eager  b plus defuddle, linkedom, turndown, unpdf imported at start-up
//   d-lazy   b plus the same four imported on first `use_deps` call
//   e-sdk-*  c plus the same four, eager or lazy (extension beyond the ticket)
//
// Usage:
//   node scripts/measure-mcp-footprint.mjs --repo-node-modules <dir> [--runs 5]
//     [--settle 5] [--window 10] [--work-dir /tmp/mcp-footprint] [--only a,b]
//     [--json out.json]
//
// --repo-node-modules defaults to ../node_modules next to this script. It must
// contain defuddle, linkedom, turndown and unpdf. The SDK is installed into
// --work-dir (a temp dir), never into the repo.

import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { cpus, loadavg, totalmem, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const SDK_VERSION = "1.32.2";
const RUNTIME_DEPS = ["defuddle", "linkedom", "turndown", "unpdf"];
const TOOL_NAMES = [
  "academic_search",
  "paper_detail",
  "cite",
  "snowball",
  "alpha_search",
  "hf_search",
  "download_paper",
  "fetch_page",
  "search_web",
];

// ---------------------------------------------------------------- options

function parseArgs(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const opts = {
    runs: 5,
    settle: 5,
    window: 10,
    workDir: "/tmp/mcp-footprint",
    repoNodeModules: resolve(here, "..", "node_modules"),
    only: null,
    json: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split("=");
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case "--runs":
        opts.runs = Number(value());
        break;
      case "--settle":
        opts.settle = Number(value());
        break;
      case "--window":
        opts.window = Number(value());
        break;
      case "--work-dir":
        opts.workDir = resolve(value());
        break;
      case "--repo-node-modules":
        opts.repoNodeModules = resolve(value());
        break;
      case "--only":
        opts.only = value().split(",");
        break;
      case "--json":
        opts.json = resolve(value());
        break;
      default:
        throw new Error(`unknown option ${argv[i]}`);
    }
  }
  return opts;
}

// ------------------------------------------------------- child programs

const TOOLS_JSON = JSON.stringify(
  TOOL_NAMES.map((name) => ({
    name,
    description: `Placeholder for ${name}, same shape for every variant.`,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up" },
        limit: { type: "integer", description: "Maximum results" },
      },
      required: ["query"],
    },
  })),
);

const HTML_SAMPLE = `<!doctype html><html><head><title>Sample post</title></head><body>
<nav><a href="/">Home</a></nav><article><h1>Sample post</h1>
<p>${"A paragraph of body text for the extractor to keep. ".repeat(12)}</p>
<pre><code>const answer = 42;</code></pre>
<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>
<p>${"Another paragraph so the page looks like content. ".repeat(12)}</p></article>
<footer>footer</footer></body></html>`;

const PDF_SAMPLE = [
  "%PDF-1.4",
  "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
  "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
  "4 0 obj<</Length 40>>stream",
  "BT /F1 12 Tf 20 50 Td (Hello MCP) Tj ET",
  "endstream endobj",
  "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
  "trailer<</Root 1 0 R/Size 6>>",
  "%%EOF",
].join("\n");

// Every child answers SIGUSR2 with one `STATS {json}` line on stderr, so the
// parent can read process.memoryUsage() and process.cpuUsage() without using
// the protocol channel (and variant a needs no stdin handling at all).
const STATS = `
process.on("SIGUSR2", () => {
  process.stderr.write("STATS " + JSON.stringify({ mem: process.memoryUsage(), cpu: process.cpuUsage() }) + "\\n");
});
`;

const DEPS_USE = `
async function useDeps({ Defuddle, parseHTML, TurndownService, unpdf }) {
  const { document } = parseHTML(${JSON.stringify(HTML_SAMPLE)});
  const page = await Defuddle(document, "https://example.com/post", { markdown: true });
  const md = new TurndownService().turndown("<h1>x</h1><p>y</p>");
  const pdf = await unpdf.getDocumentProxy(new TextEncoder().encode(${JSON.stringify(PDF_SAMPLE)}));
  const { text } = await unpdf.extractText(pdf, { mergePages: true });
  if (!page.content || !md.includes("x") || !text.includes("Hello MCP")) {
    throw new Error("use_deps produced unexpected output");
  }
  return "ok";
}
`;

// Hand-rolled loop: newline-delimited JSON-RPC 2.0 on stdin/stdout, as the MCP
// stdio transport specifies. `onCall(params)` answers tools/call.
const LOOP = `
const TOOLS = ${TOOLS_JSON};
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) void handle(JSON.parse(line));
  }
});
async function handle(m) {
  if (m.id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: m.id, result });
  const fail = (code, message) => send({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  if (m.method === "initialize") {
    reply({
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "footprint", version: "0.0.0" },
    });
  } else if (m.method === "tools/list") {
    reply({ tools: TOOLS });
  } else if (m.method === "tools/call") {
    try {
      reply({ content: [{ type: "text", text: await onCall(m.params) }] });
    } catch (e) {
      fail(-32000, String(e?.message ?? e));
    }
  } else {
    fail(-32601, "method not found");
  }
}
`;

// SDK server with the same nine placeholder tools. `fetchPageHandler` (source
// of an async function) becomes the handler of `fetch_page`, so the e variants
// can be asked to "use" the deps through a listed tool.
function sdkServer(prelude, fetchPageHandler) {
  return `${STATS}
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
${prelude}
const server = new McpServer({ name: "footprint", version: "0.0.0" });
const unused = async () => ({ content: [{ type: "text", text: "unused" }] });
const used = ${fetchPageHandler};
for (const name of ${JSON.stringify(TOOL_NAMES)}) {
  server.registerTool(
    name,
    {
      description: "Placeholder for " + name + ", same shape for every variant.",
      inputSchema: {
        query: z.string().describe("What to look up"),
        limit: z.number().int().optional().describe("Maximum results"),
      },
    },
    name === "fetch_page" ? async () => ({ content: [{ type: "text", text: String(await used()) }] }) : unused,
  );
}
await server.connect(new StdioServerTransport());
`;
}

const CHILD_SOURCES = {
  a: `${STATS}
process.stdout.write("READY\\n");
setInterval(() => {}, 2 ** 30);
`,
  b: `${STATS}${LOOP}
async function onCall() { throw new Error("no tools/call in this variant"); }
`,
  c: sdkServer("", 'async () => "unused"'),
  "d-eager": `${STATS}
import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import * as unpdf from "unpdf";
${LOOP}${DEPS_USE}
async function onCall() { return useDeps({ Defuddle, parseHTML, TurndownService, unpdf }); }
`,
  "d-lazy": `${STATS}${LOOP}${DEPS_USE}
async function onCall() {
  const [{ Defuddle }, { parseHTML }, { default: TurndownService }, unpdf] = await Promise.all([
    import("defuddle/node"),
    import("linkedom"),
    import("turndown"),
    import("unpdf"),
  ]);
  return useDeps({ Defuddle, parseHTML, TurndownService, unpdf });
}
`,
};
CHILD_SOURCES["e-sdk-eager"] = sdkServer(
  `import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import * as unpdf from "unpdf";
${DEPS_USE}`,
  "() => useDeps({ Defuddle, parseHTML, TurndownService, unpdf })",
);
CHILD_SOURCES["e-sdk-lazy"] = sdkServer(
  DEPS_USE,
  `async () => {
    const [{ Defuddle }, { parseHTML }, { default: TurndownService }, unpdf] = await Promise.all([
      import("defuddle/node"),
      import("linkedom"),
      import("turndown"),
      import("unpdf"),
    ]);
    return useDeps({ Defuddle, parseHTML, TurndownService, unpdf });
  }`,
);
// ESM requires imports before other statements only for readability; Node
// accepts them anywhere at module top level, so the STATS prefix is fine.

const VARIANTS = [
  { id: "a", label: "a: bare node", protocol: false, usesDeps: false },
  { id: "b", label: "b: hand-rolled JSON-RPC loop", protocol: true, usesDeps: false },
  { id: "c", label: "c: @modelcontextprotocol/sdk McpServer", protocol: true, usesDeps: false },
  { id: "d-eager", label: "d: b + 4 deps imported eagerly", protocol: true, usesDeps: true },
  { id: "d-lazy", label: "d: b + 4 deps imported on first use", protocol: true, usesDeps: true },
  // Extension beyond the ticket's list: the SDK server combined with the deps.
  {
    id: "e-sdk-eager",
    label: "e: c + 4 deps imported eagerly",
    protocol: true,
    usesDeps: true,
    callName: "fetch_page",
  },
  {
    id: "e-sdk-lazy",
    label: "e: c + 4 deps imported on first use",
    protocol: true,
    usesDeps: true,
    callName: "fetch_page",
  },
];

// ------------------------------------------------------------------ setup

function setup(opts) {
  mkdirSync(join(opts.workDir, "node_modules"), { recursive: true });
  const pkg = join(opts.workDir, "package.json");
  if (!existsSync(pkg)) {
    writeFileSync(
      pkg,
      JSON.stringify({ name: "mcp-footprint-scratch", private: true, type: "module" }),
    );
  }
  if (!existsSync(join(opts.workDir, "node_modules/@modelcontextprotocol/sdk/package.json"))) {
    execFileSync("npm", ["install", "--save-exact", `@modelcontextprotocol/sdk@${SDK_VERSION}`], {
      cwd: opts.workDir,
      stdio: "inherit",
    });
  }
  for (const dep of RUNTIME_DEPS) {
    const source = join(opts.repoNodeModules, dep);
    if (!existsSync(join(source, "package.json"))) {
      throw new Error(`${dep} not found under ${opts.repoNodeModules}; pass --repo-node-modules`);
    }
    const link = join(opts.workDir, "node_modules", dep);
    rmSync(link, { force: true, recursive: true });
    symlinkSync(source, link, "dir");
  }
  for (const [id, source] of Object.entries(CHILD_SOURCES)) {
    writeFileSync(join(opts.workDir, `child-${id}.mjs`), source);
  }
}

function versionOf(dir, name) {
  return JSON.parse(readFileSync(join(dir, name, "package.json"), "utf8")).version;
}

function sh(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function machineInfo(opts) {
  const sdkDir = join(opts.workDir, "node_modules");
  return {
    date: new Date().toISOString(),
    model: sh("sysctl", ["-n", "hw.model"]),
    chip: sh("sysctl", ["-n", "machdep.cpu.brand_string"]),
    cpuCount: cpus().length,
    memGiB: +(totalmem() / 2 ** 30).toFixed(1),
    macOS: sh("sw_vers", ["-productVersion"]),
    darwin: release(),
    node: process.version,
    power: sh("pmset", ["-g", "batt"]).split("\n")[0],
    lowPowerMode: sh("pmset", ["-g"]).match(/lowpowermode\s+(\d)/)?.[1] ?? "unknown",
    loadAvgAtStart: loadavg().map((n) => +n.toFixed(2)),
    versions: {
      "@modelcontextprotocol/sdk": versionOf(sdkDir, "@modelcontextprotocol/sdk"),
      zod: versionOf(sdkDir, "zod"),
      ...Object.fromEntries(RUNTIME_DEPS.map((d) => [d, versionOf(opts.repoNodeModules, d)])),
    },
  };
}

// -------------------------------------------------------------- measuring

function psSample(pid) {
  const [rss, cputime] = execFileSync("ps", ["-o", "rss=,cputime=", "-p", String(pid)], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/);
  const [m, s] = cputime.split(":");
  return { rssKiB: Number(rss), cpuSec: Number(m) * 60 + Number(s) };
}

class Child {
  constructor(file, cwd) {
    this.t0 = performance.now();
    this.proc = spawn(process.execPath, [file], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.proc.pid;
    this.lines = [];
    this.waiters = [];
    this.stderrText = "";
    this.statsWaiters = [];
    this.stdoutBuf = "";
    this.stderrBuf = "";
    this.proc.stdout.setEncoding("utf8").on("data", (c) => this.onStdout(c));
    this.proc.stderr.setEncoding("utf8").on("data", (c) => this.onStderr(c));
    this.exited = new Promise((r) => this.proc.on("exit", r));
  }
  onStdout(chunk) {
    this.stdoutBuf += chunk;
    let i;
    while ((i = this.stdoutBuf.indexOf("\n")) >= 0) {
      const line = this.stdoutBuf.slice(0, i);
      this.stdoutBuf = this.stdoutBuf.slice(i + 1);
      const at = performance.now();
      const msg = line === "READY" ? { ready: true } : JSON.parse(line);
      const key = msg.ready ? "ready" : msg.id;
      const w = this.waiters.findIndex((x) => x.key === key);
      if (w >= 0) this.waiters.splice(w, 1)[0].resolve({ msg, at });
      else this.lines.push({ key, msg, at });
    }
  }
  onStderr(chunk) {
    this.stderrBuf += chunk;
    let i;
    while ((i = this.stderrBuf.indexOf("\n")) >= 0) {
      const line = this.stderrBuf.slice(0, i);
      this.stderrBuf = this.stderrBuf.slice(i + 1);
      if (line.startsWith("STATS ")) this.statsWaiters.shift()?.(JSON.parse(line.slice(6)));
      else this.stderrText += line + "\n";
    }
  }
  next(key, timeoutMs = 30000) {
    const buffered = this.lines.findIndex((x) => x.key === key);
    if (buffered >= 0) return Promise.resolve(this.lines.splice(buffered, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timeout waiting for ${key}; stderr: ${this.stderrText}`)),
        timeoutMs,
      );
      this.waiters.push({
        key,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
      });
    });
  }
  send(obj) {
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
  }
  stats() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no STATS reply")), 5000);
      this.statsWaiters.push((s) => {
        clearTimeout(timer);
        resolve(s);
      });
      process.kill(this.pid, "SIGUSR2");
    });
  }
  async stop() {
    this.proc.stdin.end();
    this.proc.kill("SIGTERM");
    await this.exited;
  }
}

// One idle observation: RSS after `settle` s, then CPU over a `window` s window.
async function observeIdle(child, opts) {
  await sleep(opts.settle * 1000);
  const ps0 = psSample(child.pid);
  const s0 = await child.stats();
  await sleep(opts.window * 1000);
  const ps1 = psSample(child.pid);
  const s1 = await child.stats();
  const cpuUs = s1.cpu.user + s1.cpu.system - (s0.cpu.user + s0.cpu.system);
  return {
    rssKiBPs: ps0.rssKiB,
    rssMiBPs: ps0.rssKiB / 1024,
    rssMiBProcess: s0.mem.rss / 2 ** 20,
    heapUsedMiB: s0.mem.heapUsed / 2 ** 20,
    externalMiB: s0.mem.external / 2 ** 20,
    rssMiBPsEndOfWindow: ps1.rssKiB / 1024,
    // % of one core over the window; process.cpuUsage() is exact, ps has 10 ms resolution
    cpuPctProcess: (cpuUs / 1e6 / opts.window) * 100,
    cpuPctPs: ((ps1.cpuSec - ps0.cpuSec) / opts.window) * 100,
  };
}

async function runOnce(variant, opts) {
  const child = new Child(join(opts.workDir, `child-${variant.id}.mjs`), opts.workDir);
  const result = { variant: variant.id };
  try {
    if (!variant.protocol) {
      const { at } = await child.next("ready");
      result.readyMs = at - child.t0;
    } else {
      child.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "measure", version: "0.0.0" },
        },
      });
      const init = await child.next(1);
      if (!init.msg.result) throw new Error(`initialize failed: ${JSON.stringify(init.msg)}`);
      result.initializeMs = init.at - child.t0;
      child.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      child.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const list = await child.next(2);
      if (list.msg.result?.tools?.length !== TOOL_NAMES.length) {
        throw new Error(`unexpected tools/list: ${JSON.stringify(list.msg).slice(0, 200)}`);
      }
      result.toolsListMs = list.at - child.t0;
    }
    result.idle = await observeIdle(child, opts);
    if (variant.usesDeps) {
      const sentAt = performance.now();
      child.send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: variant.callName ?? "use_deps", arguments: { query: "x" } },
      });
      const reply = await child.next(3, 60000);
      if (reply.msg.error) throw new Error(`use_deps failed: ${reply.msg.error.message}`);
      result.firstUseMs = reply.at - sentAt;
      result.idleAfterUse = await observeIdle(child, opts);
    }
  } finally {
    await child.stop();
  }
  return result;
}

// -------------------------------------------------------------- reporting

const median = (xs) => {
  const s = [...xs].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const range = (xs) => [Math.min(...xs), Math.max(...xs)];

function summarize(results, pick, digits = 1) {
  const xs = results.map(pick).filter((x) => x !== undefined);
  if (xs.length === 0) return "n/a";
  const [lo, hi] = range(xs);
  return `${median(xs).toFixed(digits)} (${lo.toFixed(digits)}–${hi.toFixed(digits)})`;
}

function printTables(all, opts) {
  const rows = (title, header, build) => {
    console.log(`\n${title}\n`);
    console.log(`| Variant | ${header.join(" | ")} |`);
    console.log(`|---|${header.map(() => "---").join("|")}|`);
    for (const v of VARIANTS) {
      const rs = all.filter((r) => r.variant === v.id);
      if (rs.length) console.log(`| ${v.label} | ${build(rs).join(" | ")} |`);
    }
  };
  console.log(
    `\nMedian (min–max) over ${opts.runs} runs. Settle ${opts.settle} s, CPU window ${opts.window} s.`,
  );
  rows(
    "Idle, before first use",
    ["RSS ps MiB", "RSS process MiB", "heapUsed MiB", "CPU % (process)", "CPU % (ps)"],
    (rs) => [
      summarize(rs, (r) => r.idle.rssMiBPs),
      summarize(rs, (r) => r.idle.rssMiBProcess),
      summarize(rs, (r) => r.idle.heapUsedMiB),
      summarize(rs, (r) => r.idle.cpuPctProcess, 2),
      summarize(rs, (r) => r.idle.cpuPctPs, 2),
    ],
  );
  rows("Time from spawn, ms", ["to ready (a only)", "to initialize", "to tools/list"], (rs) => [
    summarize(rs, (r) => r.readyMs, 0),
    summarize(rs, (r) => r.initializeMs, 0),
    summarize(rs, (r) => r.toolsListMs, 0),
  ]);
  rows(
    "After first use of the four deps (d only)",
    ["first-use ms", "RSS ps MiB", "heapUsed MiB", "CPU % (process)"],
    (rs) =>
      rs[0].idleAfterUse
        ? [
            summarize(rs, (r) => r.firstUseMs, 0),
            summarize(rs, (r) => r.idleAfterUse.rssMiBPs),
            summarize(rs, (r) => r.idleAfterUse.heapUsedMiB),
            summarize(rs, (r) => r.idleAfterUse.cpuPctProcess, 2),
          ]
        : ["n/a", "n/a", "n/a", "n/a"],
  );
}

// ------------------------------------------------------------------- main

const opts = parseArgs(process.argv.slice(2));
setup(opts);
const machine = machineInfo(opts);
console.log(JSON.stringify(machine, null, 2));

const active = VARIANTS.filter((v) => !opts.only || opts.only.includes(v.id));
const all = [];
// Rounds interleave the variants so slow drift (thermals, background load)
// spreads across all of them instead of landing on the last one.
for (let round = 1; round <= opts.runs; round++) {
  for (const variant of active) {
    const r = await runOnce(variant, opts);
    all.push(r);
    console.error(
      `run ${round}/${opts.runs} ${variant.id}: rss ${r.idle.rssMiBPs.toFixed(1)} MiB, cpu ${r.idle.cpuPctProcess.toFixed(2)} %, ` +
        `list ${(r.toolsListMs ?? r.readyMs).toFixed(0)} ms` +
        (r.firstUseMs ? `, first use ${r.firstUseMs.toFixed(0)} ms` : ""),
    );
  }
}
printTables(all, { ...opts, runs: opts.runs });
if (opts.json) writeFileSync(opts.json, JSON.stringify({ machine, opts, results: all }, null, 2));
