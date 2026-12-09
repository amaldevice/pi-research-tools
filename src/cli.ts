/**
 * Pure CLI core: parse argv, call one tool, format its result. No process I/O here so
 * tests can import and drive it with injected tools. `src/cli-main.ts` is the thin
 * entrypoint that writes to stdout/stderr and sets the exit code.
 */
import { WEB_ENGINE_NAMES } from "./engines/registry.js";
import { messageOf } from "./errors.js";

export interface ToolResult {
  content: Array<{ type: string; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
  details?: unknown;
}

export interface CliTool {
  execute(toolCallId: string, params: unknown): Promise<ToolResult>;
}

export type ToolMap = {
  search: CliTool;
  detail: CliTool;
  cite: CliTool;
  snowball: CliTool;
  alpha: CliTool;
  hf: CliTool;
  download: CliTool;
  fetch: CliTool;
  web: CliTool;
  deep: CliTool;
};

export interface CliOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

const PROVIDERS = [
  "auto",
  "arxiv",
  "semantic-scholar",
  "openalex",
  "crossref",
  "garuda",
  "ieee",
] as const;
const FORMATS = [
  "apa",
  "ieee",
  "vancouver",
  "chicago",
  "harvard",
  "bibtex",
  "ris",
  "csl-json",
] as const;
const DIRECTIONS = ["backward", "forward", "both"] as const;
const MODES = ["semantic", "keyword", "agentic", "both", "all"] as const;
const TYPES = ["model", "dataset", "space", "all"] as const;
const WEB_ENGINES = ["auto", ...WEB_ENGINE_NAMES] as const;
const RECENCIES = ["day", "week", "month", "year"] as const;
const DEPTHS = ["quick", "standard", "deep"] as const;

type OptDef = {
  flag: string;
  key: string;
  kind: "number" | "enum" | "string" | "repeatable-string" | "boolean" | "sources";
  values?: readonly string[];
  required?: boolean;
};
type CmdSpec = { arg: { name: string; key: string }; options: OptDef[] };

const NUM_RESULTS: OptDef = { flag: "--num-results", key: "numResults", kind: "number" };

const SPECS = {
  search: {
    arg: { name: "query", key: "query" },
    options: [
      NUM_RESULTS,
      { flag: "--provider", key: "provider", kind: "enum", values: PROVIDERS },
    ],
  },
  detail: { arg: { name: "id", key: "id" }, options: [] },
  cite: {
    arg: { name: "id", key: "id" },
    options: [{ flag: "--format", key: "format", kind: "enum", values: FORMATS, required: true }],
  },
  snowball: {
    arg: { name: "id", key: "id" },
    options: [
      { flag: "--direction", key: "direction", kind: "enum", values: DIRECTIONS },
      NUM_RESULTS,
    ],
  },
  alpha: {
    arg: { name: "query", key: "query" },
    options: [{ flag: "--mode", key: "mode", kind: "enum", values: MODES }],
  },
  hf: {
    arg: { name: "query", key: "query" },
    options: [{ flag: "--type", key: "type", kind: "enum", values: TYPES }, NUM_RESULTS],
  },
  download: { arg: { name: "paperId", key: "paperId" }, options: [] },
  fetch: {
    arg: { name: "url", key: "url" },
    options: [
      { flag: "--max-chars", key: "maxChars", kind: "number" },
      { flag: "--browser", key: "browser", kind: "boolean" },
    ],
  },
  web: {
    arg: { name: "query", key: "query" },
    options: [
      { flag: "--engine", key: "engine", kind: "enum", values: WEB_ENGINES },
      NUM_RESULTS,
      { flag: "--domain", key: "domains", kind: "repeatable-string" },
      { flag: "--exclude-domain", key: "excludeDomains", kind: "repeatable-string" },
      { flag: "--recency", key: "recency", kind: "string", values: RECENCIES },
    ],
  },
  deep: {
    arg: { name: "query", key: "query" },
    options: [
      { flag: "--depth", key: "depth", kind: "string", values: DEPTHS },
      { flag: "--queries", key: "queries", kind: "repeatable-string" },
      { flag: "--sources", key: "sources", kind: "sources" },
      { flag: "--max-chars", key: "maxChars", kind: "number" },
      { flag: "--domain", key: "domains", kind: "repeatable-string" },
      { flag: "--exclude-domain", key: "excludeDomains", kind: "repeatable-string" },
      { flag: "--recency", key: "recency", kind: "string", values: RECENCIES },
    ],
  },
} satisfies Record<string, CmdSpec>;

type Command = keyof typeof SPECS;

const USAGE = `pi-research — academic research tools

Usage:
  pi-research search <query> [--num-results N] [--provider auto|arxiv|semantic-scholar|openalex|crossref|garuda|ieee]
  pi-research detail <id>
  pi-research cite <id> --format apa|ieee|vancouver|chicago|harvard|bibtex|ris|csl-json
  pi-research snowball <id> [--direction backward|forward|both] [--num-results N]
  pi-research alpha <query> [--mode semantic|keyword|agentic|both|all]
  pi-research hf <query> [--type model|dataset|space|all] [--num-results N]
  pi-research download <paperId>
  pi-research fetch <url> [--max-chars N] [--browser]
  pi-research web <query> [--engine auto|${WEB_ENGINE_NAMES.join("|")}] [--num-results N] [--domain D]... [--exclude-domain D]... [--recency day|week|month|year]
  pi-research deep <query> [--depth quick|standard|deep] [--queries Q]... [--sources web,academic] [--max-chars N] [--domain D]... [--exclude-domain D]... [--recency day|week|month|year]
  pi-research mcp [--tools all|core,cite,snowball|<tool>[,...]]  Start the stdio MCP server

Global flags:
  --json        Print the structured payload as pretty JSON instead of the rendering
  --help, -h    Show this help

Exit codes: 0 success, 1 tool/runtime error, 2 usage error
`;

/** Signals a usage error (exit 2), as opposed to a tool/runtime error (exit 1). */
class CliError extends Error {}

function parseArgs(command: Command, spec: CmdSpec, tokens: string[]): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  const byFlag = new Map(spec.options.map((opt) => [opt.flag, opt]));
  const positionals: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token.startsWith("-")) {
      positionals.push(token);
      continue;
    }

    const opt = byFlag.get(token);
    if (!opt) throw new CliError(`Unknown flag for ${command}: ${token}`);
    if (opt.kind === "boolean") {
      params[opt.key] = true;
      continue;
    }
    const raw = tokens[++i];
    if (raw === undefined) throw new CliError(`Flag ${opt.flag} requires a value`);

    if (opt.kind === "number") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) {
        throw new CliError(`Flag ${opt.flag} requires a positive integer, got '${raw}'`);
      }
      params[opt.key] = n;
    } else if (opt.kind === "sources") {
      // `--sources web,academic` (or `both`): expand to the tool's kind array.
      const kinds = new Set<string>();
      for (const token of raw
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)) {
        if (token === "both") {
          kinds.add("web");
          kinds.add("academic");
        } else if (token === "web" || token === "academic") {
          kinds.add(token);
        } else {
          throw new CliError(
            `Invalid value '${raw}' for ${opt.flag} (expected web | academic | web,academic | both)`,
          );
        }
      }
      if (kinds.size === 0) {
        throw new CliError(
          `Invalid value '${raw}' for ${opt.flag} (expected web | academic | web,academic | both)`,
        );
      }
      params[opt.key] = ["web", "academic"].filter((k) => kinds.has(k));
    } else if (opt.kind === "repeatable-string") {
      const list = (params[opt.key] as string[] | undefined) ?? [];
      list.push(raw);
      params[opt.key] = list;
    } else if (opt.kind === "string") {
      if (opt.values && !opt.values.includes(raw)) {
        throw new CliError(
          `Invalid value '${raw}' for ${opt.flag} (expected ${opt.values.join(" | ")})`,
        );
      }
      params[opt.key] = raw;
    } else {
      const values = opt.values ?? [];
      if (!values.includes(raw)) {
        throw new CliError(
          `Invalid value '${raw}' for ${opt.flag} (expected ${values.join(" | ")})`,
        );
      }
      params[opt.key] = raw;
    }
  }

  if (positionals.length === 0) throw new CliError(`Missing required argument: ${spec.arg.name}`);
  if (positionals.length > 1) throw new CliError(`Unexpected extra argument: ${positionals[1]}`);
  params[spec.arg.key] = positionals[0];

  for (const opt of spec.options) {
    if (opt.required && params[opt.key] === undefined)
      throw new CliError(`Missing required flag: ${opt.flag}`);
  }
  return params;
}

/** Load the real tools lazily so importing this module never pulls in providers. */
async function defaultTools(): Promise<ToolMap> {
  const [
    { academicSearchTool },
    { paperDetailTool },
    { citeTool },
    { snowballTool },
    { alphaSearchTool },
    { hfSearchTool },
    { downloadPaperTool },
    { fetchPageTool },
    { searchWebTool },
    { deepResearchTool },
  ] = await Promise.all([
    import("./tools/academic-search.js"),
    import("./tools/paper-detail.js"),
    import("./tools/cite.js"),
    import("./tools/snowball.js"),
    import("./tools/alpha-search.js"),
    import("./tools/hf-search.js"),
    import("./tools/download-paper.js"),
    import("./tools/fetch-page.js"),
    import("./tools/search-web.js"),
    import("./tools/deep-research.js"),
  ]);
  return {
    search: academicSearchTool,
    detail: paperDetailTool,
    cite: citeTool,
    snowball: snowballTool,
    alpha: alphaSearchTool,
    hf: hfSearchTool,
    download: downloadPaperTool,
    fetch: fetchPageTool,
    web: searchWebTool,
    deep: deepResearchTool,
  };
}

function textOf(result: ToolResult): string {
  return result.content?.[0]?.text ?? "";
}

export async function runCli(argv: string[], tools?: ToolMap): Promise<CliOutput> {
  try {
    const json = argv.includes("--json");
    const args = argv.filter((arg) => arg !== "--json");

    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
      return { stdout: USAGE, stderr: "", exitCode: 0 };
    }

    const [command, ...rest] = args;
    if (!Object.hasOwn(SPECS, command)) throw new CliError(`Unknown command: ${command}`);
    const spec = SPECS[command as Command];

    if (command === "download" && json) {
      throw new CliError(
        "download has no structured payload; --json is not supported for download",
      );
    }

    const params = parseArgs(command as Command, spec, rest);
    const resolved = tools ?? (await defaultTools());
    const result = await resolved[command as Command].execute("cli", params);

    if (result.isError) {
      return { stdout: "", stderr: `${textOf(result)}\n`, exitCode: 1 };
    }
    if (json) {
      if (result.structuredContent === undefined) {
        return { stdout: "", stderr: "No structured payload available for --json\n", exitCode: 1 };
      }
      return {
        stdout: `${JSON.stringify(result.structuredContent, null, 2)}\n`,
        stderr: "",
        exitCode: 0,
      };
    }
    return { stdout: `${textOf(result)}\n`, stderr: "", exitCode: 0 };
  } catch (error) {
    if (error instanceof CliError) {
      return {
        stdout: "",
        stderr: `Error: ${error.message}\nRun 'pi-research --help' for usage.\n`,
        exitCode: 2,
      };
    }
    return { stdout: "", stderr: `${messageOf(error)}\n`, exitCode: 1 };
  }
}
