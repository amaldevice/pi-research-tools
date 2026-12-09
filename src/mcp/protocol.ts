/**
 * Hand-rolled MCP protocol core (ADR 0008): one small interface —
 * a parsed JSON-RPC message in, zero or more responses out. No I/O here;
 * the stdio transport in server.ts owns framing. Later tickets widen the
 * tool set behind the same McpToolDef shape.
 */
import { messageOf } from "../errors.js";

export interface McpToolResult {
  text: string;
  isError: boolean;
}

/** One progress update from a tool execute (deep_research phase lines, #113). */
export interface McpToolUpdate {
  content: Array<{ text: string }>;
}
export type McpToolOnUpdate = (update: McpToolUpdate) => void;

export interface McpToolDef {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments, reused from the tool definition. */
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  execute(
    id: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: McpToolOnUpdate,
    clampDeadline?: number,
  ): Promise<McpToolResult>;
}

/** Arrival-anchored clamp (F2): the transport sets the deadline when a tools/call arrives. */
export interface McpClamp {
  clampDeadline: number;
  clampMs: number;
}

export type McpNotificationSink = (message: Record<string, unknown>) => void;

interface InFlightCall {
  controller: AbortController;
  cancelled: boolean;
  clamped: boolean;
  settled: boolean;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

const LEGACY_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const MODERN_VERSIONS = ["2026-07-28"];
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const UNSUPPORTED_VERSION = -32022;

type Era = "unpinned" | "legacy" | "modern";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Minimal JSON-Schema check for the keyword subset our tool schemas use. */
export function validateAgainstSchema(
  value: unknown,
  schema: unknown,
  path = "arguments",
): string | null {
  if (!isRecord(schema)) return null;
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
      return `${path}: must be one of ${schema.enum.map(String).join(", ")}`;
    }
  }
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    return `${path}: must equal ${JSON.stringify(schema.const)}`;
  }
  const type = schema.type;
  if (type === "string") {
    if (typeof value !== "string") return `${path}: expected string`;
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      return `${path}: shorter than minLength ${schema.minLength}`;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      return `${path}: longer than maxLength ${schema.maxLength}`;
  } else if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${path}: expected number`;
    if (type === "integer" && !Number.isInteger(value)) return `${path}: expected integer`;
    if (typeof schema.minimum === "number" && value < schema.minimum)
      return `${path}: below minimum ${schema.minimum}`;
    if (typeof schema.maximum === "number" && value > schema.maximum)
      return `${path}: above maximum ${schema.maximum}`;
  } else if (type === "boolean") {
    if (typeof value !== "boolean") return `${path}: expected boolean`;
  } else if (type === "array") {
    if (!Array.isArray(value)) return `${path}: expected array`;
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      return `${path}: fewer than minItems ${schema.minItems}`;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      return `${path}: more than maxItems ${schema.maxItems}`;
    if (isRecord(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        const error = validateAgainstSchema(value[i], schema.items, `${path}[${i}]`);
        if (error) return error;
      }
    }
  } else if (type === "object") {
    if (!isRecord(value)) return `${path}: expected object`;
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === "string" && !(key in value))
          return `${path}: missing required property '${key}'`;
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) return `${path}: unexpected property '${key}'`;
      }
    }
    for (const [key, propSchema] of Object.entries(properties)) {
      if (key in value) {
        const error = validateAgainstSchema(value[key], propSchema, `${path}.${key}`);
        if (error) return error;
      }
    }
  } else if (type === "null") {
    if (value !== null) return `${path}: expected null`;
  }
  return null;
}

/**
 * The progress token for a tools/call, in either era's location (#118):
 * legacy `params._meta.progressToken` and the modern namespaced
 * `params._meta["io.modelcontextprotocol/progressToken"]`.
 */
export function progressTokenOf(params: Record<string, unknown>): string | number | undefined {
  const meta = isRecord(params._meta) ? params._meta : undefined;
  const token = meta?.progressToken ?? meta?.["io.modelcontextprotocol/progressToken"];
  return typeof token === "string" || typeof token === "number" ? token : undefined;
}

export class McpProtocol {
  private era: Era = "unpinned";
  private readonly tools: McpToolDef[];
  private readonly serverInfo: { name: string; version: string };
  private sink: McpNotificationSink | undefined;
  private readonly inFlight = new Map<string, InFlightCall>();

  constructor(
    tools: McpToolDef[],
    serverInfo: { name: string; version: string },
    opts: { onNotification?: McpNotificationSink } = {},
  ) {
    this.tools = tools;
    this.serverInfo = serverInfo;
    this.sink = opts.onNotification;
  }

  /** Transport-level sink for server notifications (progress) emitted mid-call. */
  setNotificationSink(sink: McpNotificationSink | undefined): void {
    this.sink = sink;
  }

  private result(id: JsonRpcId, result: Record<string, unknown>): JsonRpcResponse {
    if (this.era === "modern") result = { resultType: "complete", ...result };
    return { jsonrpc: "2.0", id, result };
  }

  private error(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
    const error: JsonRpcResponse["error"] = { code, message };
    if (data !== undefined) error.data = data;
    return { jsonrpc: "2.0", id, error };
  }

  private unsupported(id: JsonRpcId, requested: unknown): JsonRpcResponse {
    return this.error(id, UNSUPPORTED_VERSION, "Unsupported protocol version", {
      supported: [...MODERN_VERSIONS],
      requested: typeof requested === "string" ? requested : null,
    });
  }

  /**
   * Handles one parsed message. Notifications return no responses.
   * A request on a modern-pinned connection must carry the _meta envelope;
   * missing fields are -32602 and an unknown version is -32022.
   */
  async handle(
    message: unknown,
    signal?: AbortSignal,
    clamp?: McpClamp,
  ): Promise<JsonRpcResponse[]> {
    if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      const id = isRecord(message) && "id" in message ? (message.id as JsonRpcId) : null;
      return [this.error(id, INVALID_REQUEST, "Invalid Request")];
    }
    const isNotification = !("id" in message) || message.id === undefined;
    const id = (message.id ?? null) as JsonRpcId;
    const method = message.method;
    const params = isRecord(message.params) ? message.params : {};
    const meta = isRecord(params._meta) ? params._meta : undefined;
    const metaVersion = meta?.[META_VERSION];

    if (isNotification) {
      if (method === "notifications/initialized" && this.era === "unpinned") this.era = "legacy";
      if (method === "notifications/cancelled") {
        const metaReq = isRecord(params._meta) ? params._meta.requestId : undefined;
        const requestId = params.requestId ?? metaReq;
        if (typeof requestId === "string" || typeof requestId === "number") {
          const entry = this.inFlight.get(String(requestId));
          if (entry && !entry.settled) {
            entry.cancelled = true;
            entry.controller.abort();
          }
        }
      }
      return [];
    }

    if (method === "initialize") {
      if (this.era === "modern") return [this.unsupported(id, params.protocolVersion)];
      this.era = "legacy";
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return [
        this.result(id, {
          protocolVersion: LEGACY_VERSIONS.includes(requested) ? requested : "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: this.serverInfo,
        }),
      ];
    }

    if (method === "server/discover") {
      if (this.era === "legacy") return [this.error(id, METHOD_NOT_FOUND, "Method not found")];
      if (metaVersion !== undefined && !MODERN_VERSIONS.includes(metaVersion as string)) {
        return [this.unsupported(id, metaVersion)];
      }
      this.era = "modern";
      return [
        this.result(id, {
          supportedVersions: [...MODERN_VERSIONS],
          capabilities: { tools: {} },
          ttlMs: 0,
          cacheScope: "private",
          _meta: { serverInfo: this.serverInfo },
        }),
      ];
    }

    // All other requests: a modern request is one on a modern-pinned
    // connection or carrying a protocolVersion in _meta.
    const isModern = this.era === "modern" || metaVersion !== undefined;
    if (isModern) {
      if (typeof metaVersion !== "string" || !(META_CAPABILITIES in (meta ?? {}))) {
        return [this.error(id, INVALID_PARAMS, "Missing required _meta fields for modern request")];
      }
      if (!MODERN_VERSIONS.includes(metaVersion)) return [this.unsupported(id, metaVersion)];
      this.era = "modern";
    }

    switch (method) {
      case "ping":
        if (isModern) return [this.error(id, METHOD_NOT_FOUND, "Method not found")];
        return [this.result(id, {})];
      case "tools/list":
        return [
          this.result(id, {
            tools: this.listTools(),
            ...(isModern ? { ttlMs: 0, cacheScope: "private" } : {}),
          }),
        ];
      case "tools/call": {
        const response = await this.callTool(id, params, signal, clamp);
        return response ? [response] : [];
      }
      default:
        return [this.error(id, METHOD_NOT_FOUND, "Method not found")];
    }
  }

  private listTools(): Array<Record<string, unknown>> {
    return this.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }));
  }

  private async callTool(
    id: JsonRpcId,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    clamp?: McpClamp,
  ): Promise<JsonRpcResponse | null> {
    const name = params.name;
    if (typeof name !== "string" || name.length === 0) {
      return this.error(id, INVALID_PARAMS, "tools/call requires a tool name");
    }
    const tool = this.tools.find((candidate) => candidate.name === name);
    if (!tool) return this.error(id, INVALID_PARAMS, `Tool ${name} not found`);
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!isRecord(args))
      return this.error(id, INVALID_PARAMS, "tools/call arguments must be an object");
    const validationError = validateAgainstSchema(args, tool.inputSchema);
    if (validationError)
      return this.error(
        id,
        INVALID_PARAMS,
        `Invalid arguments for tool ${name}: ${validationError}`,
      );

    const entry: InFlightCall = {
      controller: new AbortController(),
      cancelled: false,
      clamped: false,
      settled: false,
    };
    // The transport signal (#119 queue/shutdown) feeds the same per-request
    // controller as notifications/cancelled (#118): either abort cancels the
    // call and suppresses its response.
    const onExternalAbort = () => {
      entry.cancelled = true;
      entry.controller.abort();
    };
    if (signal) {
      if (signal.aborted) onExternalAbort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    this.inFlight.set(String(id), entry);
    if (entry.cancelled) {
      entry.settled = true;
      this.inFlight.delete(String(id));
      return null;
    }
    const progressToken = progressTokenOf(params);
    let sequence = 0;
    const onUpdate: McpToolOnUpdate | undefined =
      progressToken === undefined
        ? undefined
        : (update) => {
            if (entry.settled || entry.cancelled || entry.controller.signal.aborted) return;
            const message = update.content.map((c) => c.text).join("\n");
            sequence += 1;
            this.sink?.({
              jsonrpc: "2.0",
              method: "notifications/progress",
              params: { progressToken, progress: sequence, message },
            });
          };

    // Generic clamp (F2): non-deep tools get a watchdog at the arrival-anchored
    // deadline — abort with reason "clamp" (cancel uses the default reason) and
    // answer a normal isError cap result even if the tool ignores its signal.
    // deep_research instead receives the deadline and shrinks its own clock to
    // it, returning its partial Digest; no watchdog races it.
    const capText = clamp
      ? `Timed out: server time cap (${Math.round(clamp.clampMs / 1000)}s) reached.`
      : "";
    const isDeep = name === "deep_research";
    let outcome: McpToolResult;
    let clampTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const toolPromise = tool.execute(
        String(id),
        args,
        entry.controller.signal,
        onUpdate,
        clamp?.clampDeadline,
      );
      toolPromise.catch(() => {});
      if (!isDeep && clamp) {
        const remaining = clamp.clampDeadline - Date.now();
        if (remaining <= 0) {
          entry.clamped = true;
          entry.controller.abort("clamp");
          outcome = { text: capText, isError: true };
        } else {
          const clamped = new Promise<"clamped">((resolve) => {
            clampTimer = setTimeout(() => {
              entry.clamped = true;
              entry.controller.abort("clamp");
              resolve("clamped");
            }, remaining);
          });
          const raced = await Promise.race([toolPromise.then((v) => ({ v })), clamped]);
          outcome = raced === "clamped" ? { text: capText, isError: true } : raced.v;
        }
      } else {
        outcome = await toolPromise;
      }
      if (entry.clamped && !entry.cancelled) outcome = { text: capText, isError: true };
    } catch (error) {
      outcome =
        entry.clamped && !entry.cancelled
          ? { text: capText, isError: true }
          : { text: messageOf(error), isError: true };
    } finally {
      if (clampTimer) clearTimeout(clampTimer);
      entry.settled = true;
      signal?.removeEventListener("abort", onExternalAbort);
      if (this.inFlight.get(String(id)) === entry) this.inFlight.delete(String(id));
    }
    // Cancelled (#118): no response for this request, whatever execute did.
    if (entry.cancelled) return null;
    return this.result(id, {
      content: [{ type: "text", text: outcome.text }],
      isError: outcome.isError,
    });
  }
}

/** Parses one stdio line; bad JSON is a JSON-RPC parse error (id null). */
export function parseLine(line: string): { message?: unknown; parseError?: JsonRpcResponse } {
  try {
    return { message: JSON.parse(line) as unknown };
  } catch {
    return {
      parseError: {
        jsonrpc: "2.0",
        id: null,
        error: { code: PARSE_ERROR, message: "Parse error" },
      },
    };
  }
}
