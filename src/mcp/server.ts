/**
 * Stdio transport and tool adapter for `pi-research mcp` (ADR 0008/0009).
 * Loaded lazily, only for the mcp subcommand: importing this module pulls in
 * search_web (no page-reading libraries — those load on first page read via
 * fetch_page, a later ticket's tool). Transport is separate from protocol
 * logic in protocol.ts; stdout carries protocol messages only.
 */
import { createInterface } from "node:readline";
import { McpProtocol, parseLine, type McpToolDef } from "./protocol.js";
import { searchWebTool } from "../tools/search-web.js";

const SERVER_INFO = { name: "pi-research", version: "0.2.0" };

function searchWebMcpTool(): McpToolDef {
  return {
    name: searchWebTool.name,
    // MCP-specific short description (ADR 0009: at most 300 characters).
    description:
      "Search the open web through web search Engines with fallback. Returns an untrusted-content rendering with results (title, URL, snippet). Use academic_search for papers.",
    inputSchema: searchWebTool.parameters as unknown as Record<string, unknown>,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async execute(id, params) {
      const result = await searchWebTool.execute(
        id,
        params as Parameters<typeof searchWebTool.execute>[1],
      );
      return { text: result.content[0]?.text ?? "", isError: result.isError ?? false };
    },
  };
}

export function createMcpProtocol(): McpProtocol {
  return new McpProtocol([searchWebMcpTool()], SERVER_INFO);
}

/** Runs the stdio loop until stdin closes, then resolves (process exits). */
export async function runMcpStdio(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  protocol: McpProtocol = createMcpProtocol(),
): Promise<void> {
  const rl = createInterface({ input, terminal: false });
  let chain: Promise<void> = Promise.resolve();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      const { message, parseError } = parseLine(line);
      const responses = parseError ? [parseError] : await protocol.handle(message);
      for (const response of responses) output.write(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolve) => rl.on("close", resolve));
  await chain;
}
