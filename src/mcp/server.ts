/**
 * Stdio transport and tool adapters for `pi-research mcp` (ADR 0008/0009).
 * Loaded lazily, only for the mcp subcommand, so the CLI never pays for
 * this module. Adapters generalize the #116 search_web pattern to every
 * tool: reuse the parameter schema, MCP-specific short description,
 * read-only-style annotations, Rendering-only output, and a hard
 * 32,000-character cap on every result text (ADR 0009).
 */
import { createInterface } from "node:readline";
import { McpProtocol, parseLine, type McpNotificationSink, type McpToolDef } from "./protocol.js";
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

const SERVER_INFO = { name: "pi-research", version: "0.2.0" };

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

function capResultText(text: string): string {
  if (text.length <= MCP_RESULT_MAX_CHARS) return text;
  return text.slice(0, MCP_RESULT_MAX_CHARS - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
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
    async execute(id, params, signal, onUpdate) {
      const effective = opts.transformParams ? opts.transformParams(params) : params;
      const result = await tool.execute(id, effective as never, signal, onUpdate as never);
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
      "Search the open web through web search Engines with fallback. Returns an untrusted-content rendering with results (title, URL, snippet). Use academic_search for papers.",
      READ_ONLY_ANNOTATIONS,
    ),
    fetch_page: adaptTool(
      fetchPage as unknown as AdaptableTool,
      "Fetch a URL and return its text/markdown content (untrusted web data). http/https only; maxChars defaults to 12000, capped at 30000 here. Use search_web to find URLs.",
      READ_ONLY_ANNOTATIONS,
      {
        inputSchema: fetchPageMcpSchema(fetchPage),
        transformParams: clampFetchPageParams,
      },
    ),
    deep_research: adaptTool(
      deepResearch as unknown as AdaptableTool,
      "Research a question across web search and page reading; returns a bounded Digest of ranked Passages grouped under numbered sources. Untrusted web data; the server caps time (default 55s) to fit client timeouts.",
      READ_ONLY_ANNOTATIONS,
    ),
    academic_search: adaptTool(
      academicSearchTool as unknown as AdaptableTool,
      "Search academic papers across arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA and IEEE (auto fans out and merges/dedups), or pick one provider.",
      READ_ONLY_ANNOTATIONS,
    ),
    paper_detail: adaptTool(
      paperDetailTool as unknown as AdaptableTool,
      "Resolve a DOI, arXiv id, GARUDA id, ieee:<n> or paper URL to one complete record: title, authors, abstract, venue, year, DOI, links.",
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

/** Runs the stdio loop until stdin closes, then resolves (process exits). */
export async function runMcpStdio(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  protocol: McpProtocol = createMcpProtocol(),
): Promise<void> {
  protocol.setNotificationSink((message) => {
    output.write(`${JSON.stringify(message)}\n`);
  });
  const rl = createInterface({ input, terminal: false });
  // Lines are handled as they arrive, not serialised behind a running call:
  // a notifications/cancelled (or ping) must take effect while a long
  // tools/call is in flight (#118; #119 adds the 2-concurrency queue).
  const pending = new Set<Promise<void>>();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const job = (async () => {
      const { message, parseError } = parseLine(line);
      const responses = parseError ? [parseError] : await protocol.handle(message);
      for (const response of responses) output.write(`${JSON.stringify(response)}\n`);
    })();
    pending.add(job);
    void job.finally(() => pending.delete(job));
  });
  await new Promise<void>((resolve) => rl.on("close", resolve));
  while (pending.size > 0) await Promise.all(pending);
}
