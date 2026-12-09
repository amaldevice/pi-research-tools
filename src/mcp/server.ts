/**
 * Stdio transport and tool adapters for `pi-research mcp` (ADR 0008/0009).
 * Loaded lazily, only for the mcp subcommand, so the CLI never pays for
 * this module. Adapters generalize the #116 search_web pattern to every
 * tool: reuse the parameter schema, MCP-specific short description,
 * read-only-style annotations, Rendering-only output, and a hard
 * 32,000-character cap on every result text (ADR 0009).
 */
import {
  McpProtocol,
  parseLine,
  type JsonRpcResponse,
  type McpNotificationSink,
  type McpToolDef,
} from "./protocol.js";
import { CORE_TOOL_NAMES } from "./tool-selection.js";
import { searchWebTool } from "../tools/search-web.js";
import { fetchPageTool, createFetchPageTool } from "../tools/fetch-page.js";
import { createDeepResearchTool } from "../tools/deep-research.js";
import { academicSearchTool } from "../tools/academic-search.js";
import { paperDetailTool } from "../tools/paper-detail.js";
import { downloadPaperTool } from "../tools/download-paper.js";
import { citeTool } from "../tools/cite.js";
import { snowballTool } from "../tools/snowball.js";
import { alphaSearchTool } from "../tools/alpha-search.js";
import { hfSearchTool } from "../tools/hf-search.js";

import packageJson from "../../package.json" with { type: "json" };

const SERVER_INFO = { name: "pi-research", version: packageJson.version };

/** ADR 0009: no MCP result exceeds 32,000 characters. */
export const MCP_RESULT_MAX_CHARS = 32_000;

/** ADR 0009 default wall-clock clamp for MCP calls, in ms. */
export const MCP_DEFAULT_MAX_MS = 55_000;

/**
 * Reads PI_RESEARCH_MCP_MAX_SECONDS for one call (#118). Unset → 55s; a
 * positive integer overrides (a larger value restores the real deep clock);
 * anything else falls back to 55s with a stderr note.
 */
export function resolveMcpMaxMs(
  env: Record<string, string | undefined> = process.env,
  onInvalid: (message: string) => void = (m) => process.stderr.write(`${m}\n`),
): number {
  const raw = env.PI_RESEARCH_MCP_MAX_SECONDS;
  if (raw === undefined || raw.trim() === "") return MCP_DEFAULT_MAX_MS;
  const seconds = Number(raw.trim());
  if (Number.isInteger(seconds) && seconds > 0) return seconds * 1000;
  onInvalid(
    `pi-research mcp: ignoring invalid PI_RESEARCH_MCP_MAX_SECONDS=${JSON.stringify(raw)}; using the 55s default`,
  );
  return MCP_DEFAULT_MAX_MS;
}
const TRUNCATION_MARKER = "\n[truncated to fit the MCP result cap]";

/**
 * Cap one result text at 32,000 chars (F3): cut at the last paragraph
 * boundary, else line boundary, else sentence boundary within the budget —
 * never mid-word or mid-sentence when a boundary exists; hard slice only as
 * the no-boundary fallback. The marker counts against the cap.
 */
export function capResultText(text: string): string {
  if (text.length <= MCP_RESULT_MAX_CHARS) return text;
  const limit = MCP_RESULT_MAX_CHARS - TRUNCATION_MARKER.length;
  const head = text.slice(0, limit);
  const paragraph = head.lastIndexOf("\n\n");
  const line = head.lastIndexOf("\n");
  const sentence = head.lastIndexOf(". ");
  let cut = limit;
  if (paragraph > 0) cut = paragraph;
  else if (line > 0) cut = line;
  else if (sentence > 0) cut = sentence + 1; // keep the period
  return head.slice(0, cut) + TRUNCATION_MARKER;
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

interface AdaptableTool {
  name: string;
  parameters: unknown;
  execute(
    id: string,
    params: never,
    signal?: AbortSignal,
    onUpdate?: (update: { content: Array<{ text: string }> }) => void,
    clampDeadline?: number,
  ): Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
}

type FetchPageToolType = ReturnType<typeof createFetchPageTool>;
type DeepResearchToolType = ReturnType<typeof createDeepResearchTool>;

/** Injectable tool instances (tests drive loopback-friendly factories). */
export interface McpToolDeps {
  fetchPageTool?: FetchPageToolType;
  deepResearchTool?: DeepResearchToolType;
}

function adaptTool(
  tool: AdaptableTool,
  description: string,
  annotations: Record<string, unknown>,
  opts: {
    inputSchema?: Record<string, unknown>;
    transformParams?: (params: Record<string, unknown>) => Record<string, unknown>;
  } = {},
): McpToolDef {
  return {
    name: tool.name,
    // MCP-specific short description (ADR 0009: at most 300 characters).
    description,
    inputSchema: opts.inputSchema ?? (tool.parameters as Record<string, unknown>),
    annotations,
    async execute(id, params, signal, onUpdate, clampDeadline) {
      const effective = opts.transformParams ? opts.transformParams(params) : params;
      const result = await tool.execute(
        id,
        effective as never,
        signal,
        onUpdate as never,
        clampDeadline,
      );
      return {
        text: capResultText(result.content[0]?.text ?? ""),
        isError: result.isError ?? false,
      };
    },
  };
}

/**
 * fetch_page on the MCP surface (ADR 0009): no `browser` parameter (it can
 * launch a Chrome), maxChars defaults to 12,000 and caps at 30,000. The
 * schema is a copy — the pi tool's own schema is not mutated — and params
 * are clamped defensively before execute (schema default/maximum alone
 * would not apply, since validation only rejects).
 */
function fetchPageMcpSchema(tool: FetchPageToolType): Record<string, unknown> {
  const schema = JSON.parse(JSON.stringify(tool.parameters)) as Record<string, any>;
  delete schema.properties.browser;
  if (Array.isArray(schema.required))
    schema.required = schema.required.filter((key: string) => key !== "browser");
  schema.properties.maxChars = {
    ...schema.properties.maxChars,
    description: "Maximum characters of content (default 12000, maximum 30000)",
    default: 12_000,
    maximum: 30_000,
  };
  return schema;
}

function clampFetchPageParams(params: Record<string, unknown>): Record<string, unknown> {
  const effective = { ...params };
  delete effective.browser;
  const maxChars = effective.maxChars;
  effective.maxChars =
    typeof maxChars === "number" && Number.isFinite(maxChars)
      ? Math.max(1, Math.min(30_000, Math.floor(maxChars)))
      : 12_000;
  return effective;
}

export function createMcpTools(
  names: readonly string[] = CORE_TOOL_NAMES,
  deps: McpToolDeps = {},
): McpToolDef[] {
  const fetchPage = deps.fetchPageTool ?? fetchPageTool;
  // Default deep_research carries the per-call 55s clamp (read from env on
  // every call, #118); injected tools (tests) keep their own deps untouched.
  const deepResearch =
    deps.deepResearchTool ??
    createDeepResearchTool({ maxWallMs: () => resolveMcpMaxMs(process.env) });
  const byName: Record<string, McpToolDef> = {
    search_web: adaptTool(
      searchWebTool as unknown as AdaptableTool,
      "Search the open web via search Engines with fallback. Returns an untrusted-content rendering (title, URL, snippet). Use academic_search for papers.",
      READ_ONLY_ANNOTATIONS,
    ),
    fetch_page: adaptTool(
      fetchPage as unknown as AdaptableTool,
      "Fetch a URL's text/markdown (untrusted web data). http/https only; maxChars defaults to 12000, capped at 30000. Use search_web to find URLs.",
      READ_ONLY_ANNOTATIONS,
      {
        inputSchema: fetchPageMcpSchema(fetchPage),
        transformParams: clampFetchPageParams,
      },
    ),
    deep_research: adaptTool(
      deepResearch as unknown as AdaptableTool,
      "Research a question via web search/page reading; returns a bounded Digest of ranked Passages under numbered sources. Untrusted; server caps time (default 55s) for client timeouts.",
      READ_ONLY_ANNOTATIONS,
    ),
    academic_search: adaptTool(
      academicSearchTool as unknown as AdaptableTool,
      "Search academic papers (arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA, IEEE; auto fan-out merges/dedups), or pick one provider.",
      READ_ONLY_ANNOTATIONS,
    ),
    paper_detail: adaptTool(
      paperDetailTool as unknown as AdaptableTool,
      "Resolve a DOI, arXiv id, GARUDA id, ieee:<n> or paper URL to one record: title, authors, abstract, venue, year, DOI, links.",
      READ_ONLY_ANNOTATIONS,
    ),
    cite: adaptTool(
      citeTool as unknown as AdaptableTool,
      "Format a DOI (bare, doi.org URL or doi: URL) as a citation: apa, ieee, vancouver, chicago, harvard, bibtex, ris or csl-json.",
      READ_ONLY_ANNOTATIONS,
    ),
    snowball: adaptTool(
      snowballTool as unknown as AdaptableTool,
      "Walk a seed DOI to its references (Crossref, backward) and citing works (OpenAlex, forward); direction both/backward/forward.",
      READ_ONLY_ANNOTATIONS,
    ),
    alpha_search: adaptTool(
      alphaSearchTool as unknown as AdaptableTool,
      "Search alphaXiv papers by topic (semantic, keyword, agentic, both or all mode; keyless endpoint returns one ranked list).",
      READ_ONLY_ANNOTATIONS,
    ),
    hf_search: adaptTool(
      hfSearchTool as unknown as AdaptableTool,
      "Search HuggingFace models, datasets and spaces by topic; returns titles, URLs and license/base-model tags.",
      READ_ONLY_ANNOTATIONS,
    ),
    download_paper: adaptTool(
      downloadPaperTool as unknown as AdaptableTool,
      "Download an arXiv paper PDF to ~/Downloads/arxiv/. Accepts an arXiv ID or arXiv URL. Writes a file.",
      // Not read-only: it writes a PDF to disk (ADR 0009).
      { ...READ_ONLY_ANNOTATIONS, readOnlyHint: false },
    ),
  };
  return names.map((name) => {
    const tool = byName[name];
    if (!tool) throw new Error(`Unknown MCP tool: ${name}`);
    return tool;
  });
}

export function createMcpProtocol(
  names: readonly string[] = CORE_TOOL_NAMES,
  deps: McpToolDeps = {},
  opts: { onNotification?: McpNotificationSink } = {},
): McpProtocol {
  return new McpProtocol(createMcpTools(names, deps), SERVER_INFO, opts);
}

/** ADR 0008: a single input line over 1 MiB is rejected and discarded. */
export const MCP_MAX_LINE_BYTES = 1024 * 1024;
/** ADR 0008: at most two tools/call run at once; the rest queue FIFO. */
export const MCP_MAX_CONCURRENT_CALLS = 2;
/** After aborting in-flight calls on shutdown, wait at most this long for them to settle. */
const SHUTDOWN_GRACE_MS = 1000;

const LINE_TOO_LONG_RESPONSE: JsonRpcResponse = {
  jsonrpc: "2.0",
  id: null,
  error: { code: -32700, message: "Parse error" },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Runs the stdio loop until stdin closes or SIGTERM/SIGINT arrives, then
 * resolves (the real server exits). Shutdown aborts every in-flight (and
 * queued) call first and gives them a short grace to settle; a call that
 * ignores its signal cannot keep the process alive on the real stdin.
 *
 * Framing is capped while reading: once a line passes 1 MiB its bytes are
 * dropped (never buffered) and one -32700 is answered at its newline.
 * Only tools/call queues behind the 2-wide FIFO semaphore; protocol
 * messages (initialize/list/ping/…) dispatch immediately, and call
 * responses may be written out of order by id.
 */
export async function runMcpStdio(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  protocol: McpProtocol = createMcpProtocol(),
): Promise<void> {
  let shuttingDown = false;
  // Progress notifications are written to stdout as they happen (#118).
  protocol.setNotificationSink((message) => {
    if (!shuttingDown) output.write(`${JSON.stringify(message)}\n`);
  });
  const controllers = new Set<AbortController>();
  const callControllers = new Map<string, AbortController>();
  const pending = new Set<Promise<void>>();

  const writeResponses = (responses: JsonRpcResponse[]): void => {
    if (shuttingDown) return;
    for (const response of responses) output.write(`${JSON.stringify(response)}\n`);
  };

  const track = (task: Promise<void>): void => {
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };

  // FIFO semaphore, 2 wide, tools/call only.
  let running = 0;
  const waiters: Array<() => void> = [];
  const acquire = (): Promise<void> =>
    new Promise((resolve) => {
      if (running < MCP_MAX_CONCURRENT_CALLS && waiters.length === 0) {
        running += 1;
        resolve();
      } else {
        waiters.push(() => {
          running += 1;
          resolve();
        });
      }
    });
  const release = (): void => {
    running -= 1;
    waiters.shift()?.();
  };

  const dispatchNow = (message: unknown): void => {
    track(
      (async () => {
        try {
          writeResponses(await protocol.handle(message));
        } catch {
          // One bad message must not kill the loop.
        }
      })(),
    );
  };

  const dispatchCall = (message: unknown): void => {
    // F2: clamp measured from ARRIVAL (queue wait counts), read per call.
    const clampMs = resolveMcpMaxMs(process.env);
    const clamp = { clampMs, clampDeadline: Date.now() + clampMs };
    const controller = new AbortController();
    controllers.add(controller);
    const callId =
      isRecord(message) && (typeof message.id === "string" || typeof message.id === "number")
        ? String(message.id)
        : undefined;
    if (callId !== undefined) callControllers.set(callId, controller);
    track(
      (async () => {
        await acquire();
        try {
          if (controller.signal.aborted) return;
          const responses = await protocol.handle(message, controller.signal, clamp);
          writeResponses(responses);
        } catch {
          // Aborted/failed calls settle silently during shutdown.
        } finally {
          if (callId !== undefined && callControllers.get(callId) === controller)
            callControllers.delete(callId);
          release();
          controllers.delete(controller);
        }
      })(),
    );
  };

  const handleLine = (line: string): void => {
    if (!line.trim()) return;
    const { message, parseError } = parseLine(line);
    if (parseError) {
      writeResponses([parseError]);
      return;
    }
    if (isRecord(message) && message.method === "tools/call" && "id" in message) {
      dispatchCall(message);
    } else {
      // A cancelled queued call never reaches the protocol (#118/#119): abort
      // its transport controller so the semaphore slot skips it entirely. A
      // running call is also linked to that signal in the protocol.
      if (isRecord(message) && message.method === "notifications/cancelled") {
        const params = isRecord(message.params) ? message.params : {};
        const requestId = params.requestId;
        if (typeof requestId === "string" || typeof requestId === "number")
          callControllers.get(String(requestId))?.abort();
      }
      dispatchNow(message);
    }
  };

  // Capped framing over raw chunks (no readline: it buffers unboundedly).
  let parts: Buffer[] = [];
  let partBytes = 0;
  let discarding = false;
  const onLineComplete = (): void => {
    if (discarding) {
      discarding = false;
      writeResponses([LINE_TOO_LONG_RESPONSE]);
    } else if (partBytes > 0) {
      handleLine(Buffer.concat(parts, partBytes).toString("utf8"));
    }
    parts = [];
    partBytes = 0;
  };
  const onChunk = (chunk: Buffer | string): void => {
    if (shuttingDown) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    let idx: number;
    while ((idx = buf.indexOf(0x0a, start)) >= 0) {
      const segment = buf.subarray(start, idx);
      if (!discarding) {
        if (partBytes + segment.length > MCP_MAX_LINE_BYTES) discarding = true;
        else {
          parts.push(segment);
          partBytes += segment.length;
        }
      }
      onLineComplete();
      start = idx + 1;
    }
    const rest = buf.subarray(start);
    if (rest.length > 0 && !discarding) {
      if (partBytes + rest.length > MCP_MAX_LINE_BYTES) {
        discarding = true;
        parts = [];
        partBytes = 0;
      } else {
        parts.push(rest);
        partBytes += rest.length;
      }
    }
  };

  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let shutdownStarted = false;
  const shutdown = async (): Promise<void> => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    shuttingDown = true;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    waiters.length = 0;
    if (pending.size > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => setTimeout(resolve, SHUTDOWN_GRACE_MS)),
      ]);
    }
    resolveDone();
  };

  const onSignal = (): void => {
    void shutdown().then(() => {
      // The real server must not linger on handles an aborted tool left open.
      if (input === process.stdin) process.exit(0);
    });
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  const onEnd = (): void => {
    // Flush a final unterminated line, then shut down like a signal.
    if (!shuttingDown) {
      if (discarding) {
        discarding = false;
        parts = [];
        partBytes = 0;
        writeResponses([LINE_TOO_LONG_RESPONSE]);
      } else if (partBytes > 0) {
        const line = Buffer.concat(parts, partBytes).toString("utf8");
        parts = [];
        partBytes = 0;
        handleLine(line);
      }
    }
    void shutdown();
  };

  input.on("data", onChunk);
  input.on("end", onEnd);
  input.on("close", onEnd);
  try {
    await done;
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    input.off("data", onChunk);
    input.off("end", onEnd);
    input.off("close", onEnd);
  }
}
