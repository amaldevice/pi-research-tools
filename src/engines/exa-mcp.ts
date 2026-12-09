import { clean } from "../text.js";
import type { EngineErrorKind, WebResult } from "../types.js";
import {
  EngineFailure,
  parseRetryAfterMs,
  type EngineSearchRequest,
  type WebEngine,
} from "./types.js";
import { canonicalUrlKey, truncateSnippet } from "./shared.js";

const ENDPOINT = "https://mcp.exa.ai/mcp";
const RATE_LIMITED_TEXT_PREFIX = "You've hit Exa's free MCP rate limit";

/**
 * Exa MCP (keyless) kind mapping (docs/research/keyless-engine-contracts.md
 * §1.4, spec #60 error kinds):
 * - HTTP 429 (transport, JSON-RPC -32000) and a 200 tool-level result flagged
 *   `_meta["ai.exa/rateLimited"] === true` (or carrying the rate-limit text)
 *   are both `rate_limit` — the same condition spelled two ways.
 * - HTTP 401 is `auth`; HTTP 403 without a key is the IPv6/proxied-path
 *   problem (research §1.4), not a bad key and not a limit, so it is
 *   `config` (retrying soon cannot fix the network path); other 4xx follow
 *   the other adapters' `config` fallback.
 * - 408/5xx, a 200 `isError` result without the rate-limit flag, a 200
 *   JSON-RPC error other than -32000, and a 200 body that is not a parseable
 *   JSON-RPC/SSE reply are all `transient` (the malformed-200 choice matches
 *   the keyed adapters).
 * - A thrown fetch is `network`.
 */
function kindForStatus(status: number): EngineErrorKind {
  if (status === 401) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 408 || status >= 500) return "transient";
  return "config";
}

type JsonRpcMessage = {
  result?: Record<string, unknown>;
  error?: { code?: unknown; message?: unknown } | string;
};

/**
 * Extract JSON-RPC messages from a reply body: SSE `data:` lines
 * (`event: message` + one JSON payload per event, possibly split over
 * several `data:` lines) or a bare JSON body. Returns undefined when no
 * JSON-RPC message can be read at all.
 */
function parseJsonRpcMessages(bodyText: string): JsonRpcMessage[] | undefined {
  const messages: JsonRpcMessage[] = [];
  const collect = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        messages.push(parsed as JsonRpcMessage);
      }
    } catch {
      // Not JSON: this data block carries no JSON-RPC message.
    }
  };

  let sawDataLine = false;
  let dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length > 0) collect(dataLines.join("\n"));
    dataLines = [];
  };
  for (const line of bodyText.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      sawDataLine = true;
      dataLines.push(line.slice("data:".length).replace(/^ /, ""));
    } else if (line.trim() === "") {
      flush();
    } else if (!line.startsWith("event:") && !line.startsWith(":")) {
      // A non-SSE line: fall through to the bare-JSON attempt below.
      dataLines = [];
    }
  }
  flush();
  if (messages.length > 0) return messages;
  if (sawDataLine) return undefined;
  collect(bodyText);
  return messages.length > 0 ? messages : undefined;
}

function errorMessageOf(message: JsonRpcMessage): string | undefined {
  // JSON-RPC shape first (`error.message`); tolerate a plain HTTP error body
  // (`{"error":"…"}` / `{"message":"…"}`) on non-2xx replies.
  const rpcError = message.error;
  if (typeof rpcError === "string") return rpcError || undefined;
  const messageText = rpcError?.message;
  if (typeof messageText === "string" && messageText) return messageText;
  const topLevel = (message as Record<string, unknown>).message;
  return typeof topLevel === "string" && topLevel ? topLevel : undefined;
}

function publishedDateOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  if (/\d/.test(value) && (/[a-z]{3,}/i.test(value) || value.includes("/"))) {
    const at = Date.parse(value);
    if (!Number.isNaN(at)) return new Date(at).toISOString().slice(0, 10);
  }
  return undefined;
}

/**
 * Parse the flat text blocks of a `web_search_exa` reply
 * (`Title: …\nURL: …\nPublished: …\nAuthor: …\nHighlights:\n…` per result,
 * research §1.1 [live]) into the shared result shape. A new `Title:` line
 * starts a new result; `---` separator lines are ignored.
 */
function parseResultText(text: string, numResults: number): WebResult[] {
  const seen = new Set<string>();
  const mapped: WebResult[] = [];
  let current: {
    title: string;
    url: string;
    published?: string;
    snippetLines: string[];
    inHighlights: boolean;
  } | null = null;

  const flush = () => {
    if (!current) return;
    const url = current.url.trim();
    if (url && !seen.has(canonicalUrlKey(url))) {
      seen.add(canonicalUrlKey(url));
      const publishedDate = publishedDateOf(current.published);
      mapped.push({
        title: current.title.trim() || url,
        url,
        snippet: truncateSnippet(current.snippetLines.join(" ")),
        engine: "exa-mcp",
        ...(publishedDate ? { publishedDate } : {}),
      });
    }
    current = null;
  };

  for (const line of text.split(/\r?\n/)) {
    if (/^Title:/i.test(line)) {
      flush();
      current = {
        title: line.slice(line.indexOf(":") + 1),
        url: "",
        snippetLines: [],
        inHighlights: false,
      };
    } else if (!current) {
      continue;
    } else if (/^URL:/i.test(line)) {
      current.url = line.slice(line.indexOf(":") + 1).trim();
      current.inHighlights = false;
    } else if (/^Published(?: Date)?:/i.test(line)) {
      current.published = line.slice(line.indexOf(":") + 1).trim();
      current.inHighlights = false;
    } else if (/^Author:/i.test(line)) {
      current.inHighlights = false;
    } else if (/^Highlights?:/i.test(line)) {
      current.inHighlights = true;
      const rest = line.slice(line.indexOf(":") + 1).trim();
      if (rest) current.snippetLines.push(rest);
    } else if (line.trim() === "---") {
      current.inHighlights = false;
    } else if (current.inHighlights) {
      current.snippetLines.push(line);
    }
  }
  flush();
  return mapped.slice(0, numResults);
}

function contentTexts(result: Record<string, unknown>): string[] {
  const content = result.content;
  if (!Array.isArray(content)) return [];
  const texts: string[] = [];
  for (const entry of content) {
    if (entry && typeof entry === "object") {
      const text = (entry as Record<string, unknown>).text;
      if (typeof text === "string") texts.push(text);
    }
  }
  return texts;
}

async function exaMcpSearch(request: EngineSearchRequest): Promise<WebResult[]> {
  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      // Keyless by design (#73): no x-api-key/Authorization header is sent.
      // Filter support is unverified (spec #60), so no domain/recency params
      // are invented here; the caller re-applies them client-side (#67).
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search_exa",
          arguments: { query: request.query, numResults: request.numResults },
        },
      }),
      signal: request.signal,
    });
  } catch (error) {
    throw new EngineFailure(
      "exa-mcp",
      "network",
      error instanceof Error ? error.message : String(error),
    );
  }

  const bodyText = await response.text().catch(() => "");
  const messages = parseJsonRpcMessages(bodyText);
  const message = messages?.find((m) => m.result !== undefined || m.error !== undefined);

  if (!response.ok) {
    throw new EngineFailure(
      "exa-mcp",
      kindForStatus(response.status),
      (message && errorMessageOf(message)) || `Exa MCP HTTP ${response.status}`,
      parseRetryAfterMs(response),
    );
  }

  if (!message) {
    throw new EngineFailure("exa-mcp", "transient", "Exa MCP returned a malformed response");
  }

  if (message.error !== undefined) {
    const text = errorMessageOf(message) ?? "Exa MCP returned an error";
    throw new EngineFailure(
      "exa-mcp",
      typeof message.error === "object" && message.error.code === -32000
        ? "rate_limit"
        : "transient",
      text,
      parseRetryAfterMs(response),
    );
  }

  const result = message.result as Record<string, unknown>;
  const texts = contentTexts(result);
  const joined = texts.join("\n");

  if (result.isError === true) {
    const meta = result._meta;
    const rateLimited =
      (meta !== null &&
        typeof meta === "object" &&
        (meta as Record<string, unknown>)["ai.exa/rateLimited"] === true) ||
      joined.trimStart().startsWith(RATE_LIMITED_TEXT_PREFIX);
    throw new EngineFailure(
      "exa-mcp",
      rateLimited ? "rate_limit" : "transient",
      clean(joined) || "Exa MCP returned an error",
      parseRetryAfterMs(response),
    );
  }

  if (!Array.isArray(result.content)) {
    throw new EngineFailure("exa-mcp", "transient", "Exa MCP returned a malformed response");
  }

  return parseResultText(joined, request.numResults);
}

export const exaMcpEngine: WebEngine = {
  name: "exa-mcp",
  // No envVar: keyless, always ready.
  filters: { domains: "none", recency: "none" },
  search: exaMcpSearch,
};
