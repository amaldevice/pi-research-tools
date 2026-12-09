# MCP protocol, SDK, and a minimal stdio server

Ticket: [amaldevice/pi-research-tools#96](https://github.com/amaldevice/pi-research-tools/issues/96)
("Research: MCP server protocol, SDK, and a minimal stdio implementation"), child of map #95, blocks #103
and #104.

Question: what does a stdio MCP server for this package need to implement, and should it use the official
TypeScript SDK or a hand-rolled JSON-RPC loop? This note reports facts and a size and risk comparison. It
does not choose; a grilling ticket does.

Spec facts were read on 2026-12-09 from `modelcontextprotocol.io`. SDK size, memory and behavior numbers were
measured on 2026-12-09 on one machine (macOS, Darwin arm64) in `/tmp/mcp-measure`, on Node 22.23.5
(`npm i node@22` into the scratch directory, because the machine default is Node 24.16.0). The repo checkout
and `src/` were not modified. Numbers marked "registry" come from `npm view` or the npm downloads API;
"measured" means a fresh install, an esbuild run, or a script run. Section 9 lists what was not verified.

## 1. TL;DR

| | A. SDK v2 (`@modelcontextprotocol/server`) | B. SDK v1 (`@modelcontextprotocol/sdk`) | C. Hand-rolled loop (prototype) |
|---|---|---|---|
| Version measured | 2.5.0 (2026-12-08) | 1.32.2 (2026-10-23) | 94 lines, 4,089 B source |
| Revisions served | `2026-07-28` and `2025-11-25` and earlier, from one factory | `2025-11-25` and earlier only (`server/discover` returns `-32601`) | both, as written (see §6.4 for what it omits) |
| License / `engines.node` | Apache-2.0 / `>=20` | MIT / `>=18` | none / n/a |
| Runtime dependencies | 4 packages: server, core, `zod`, `@opentelemetry/api` | 93 packages (express, hono, ajv, jose, zod, ...) | 0 |
| Install size (apparent bytes) | 15,458 KiB, 1,583 files | 17,013 KiB, 3,637 files | 0 |
| esbuild bundle, unminified | 866,145 B | 1,361,756 B | 3,132 B |
| esbuild bundle, minified (gzip) | 425,449 B (117,635 B) | 730,786 B (168,540 B) | 2,151 B (1,134 B) |
| Peak RSS, server up and one `initialize` answered (median of 7) | 68.8 MB from `node_modules`, 60.5 MB minified bundle | 66.9 MB / 63.3 MB | 41.0 MB |
| Time to first response (median of 7) | 109 ms / 80 ms (bundle min) | 107 ms / 85 ms | 54 ms |
| Import cost alone | +28 MB RSS, about 45 ms | +27 MB RSS, about 46 ms | n/a |
| Baseline | `node -e 0`: 37.9 MB peak RSS | same | same |
| Native addons / install scripts | none / none | none / none | n/a |

Findings in one paragraph each:

- **Revisions.** The current revision is `2026-07-28` (stateless: no `initialize`, no `ping`, mandatory
  `server/discover`, per-request `_meta`). Revisions `2025-11-25` and earlier use the `initialize` handshake. The
  spec lets one server speak both and says how to tell the two apart (§2.4).
- **Clients.** Of the clients checked, Claude Code and omp speak `2026-07-28` and fall back to `initialize`.
  Codex defaults to the legacy handshake with `2026-07-28` behind an off-by-default feature. Cursor says it
  supports `2025-11-25` and earlier only. Kiro's changelog says "latest MCP protocol revision" without naming
  one (§5).
- **SDK.** The SDK has two live lines. v2 serves both eras from `serveStdio(factory)`; v1 only serves legacy.
  v2 adds `zod` (6.0 MiB installed) and `@opentelemetry/api` to a repo whose lockfile has neither today (§4).
- **Hand-rolled.** A 94-line loop answered every probe in §6 for both eras and handled cancellation and
  progress. It leaves out request validation the SDK does (§6.4), so its size is a lower bound.
- **TS SDK client timeouts.** The TS SDK client's default request timeout is 60 s and progress does not
  reset it by default. This matters for a 120 s `deep` call from a client built on that SDK (§7).

## 2. Protocol facts

### 2.1 Revisions

| Revision | Status on 2026-12-09 | What it added that touches a stdio tool server |
|---|---|---|
| `2024-11-05` | Final | `initialize`, `ping`, `tools/*`, cancellation, progress, logging |
| `2025-03-26` | Final | Tool annotations, Streamable HTTP, JSON-RPC batching ([changelog](https://modelcontextprotocol.io/specification/2025-03-26/changelog.md)) |
| `2025-06-18` | Final | `structuredContent` and `outputSchema`, tool `title`, batching removed ([changelog](https://modelcontextprotocol.io/specification/2025-06-18/changelog.md)) |
| `2025-11-25` | Final | Icons, tool-name rules, input-validation errors as tool errors, JSON Schema 2020-12 default, experimental tasks ([changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog.md)) |
| `2026-07-28` | **Current** ([versioning](https://modelcontextprotocol.io/specification/versioning.md)) | Stateless core (§2.2) ([changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog.md)) |
| `draft` | Draft | Not examined |

The roadmap (last updated 2026-11-16) targets the next release on 2027-03-30 and calls its contents "current
thinking rather than firm commitments" ([roadmap](https://modelcontextprotocol.io/development/roadmap.md)). Two
roadmap items touch this package: a redesign of the `tools/call` result shape ("`tools/call` allows returning
both `content` and `structuredContent` at the same time, which has confused server and client authors alike"),
and "HTTP over stdio", where Streamable HTTP would be spoken over stdin and stdout for local servers.

### 2.2 What `2026-07-28` changed (relevant parts)

From the [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog.md):

- `initialize` and `notifications/initialized` are removed. Every request carries
  `_meta["io.modelcontextprotocol/protocolVersion"]` and `_meta["io.modelcontextprotocol/clientCapabilities"]`
  (both required, missing means `-32602`). `clientInfo` is optional on requests; `serverInfo` in result
  `_meta` is a SHOULD ([basic, `_meta`](https://modelcontextprotocol.io/specification/2026-07-28/basic/index.md)).
- `server/discover` is mandatory for servers. It returns `supportedVersions`, `capabilities`, `serverInfo` in
  `_meta`, optional `instructions`, and required `ttlMs` and `cacheScope`
  ([discover](https://modelcontextprotocol.io/specification/2026-07-28/server/discover.md)).
- `ping`, `logging/setLevel` and `notifications/roots/list_changed` are removed. The log level is set per
  request through `_meta["io.modelcontextprotocol/logLevel"]`, and the server MUST NOT emit
  `notifications/message` for a request that lacks it. Logging as a feature is Deprecated; the spec says to log
  to `stderr` on stdio ([logging](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/logging.md),
  [deprecated](https://modelcontextprotocol.io/specification/2026-07-28/deprecated.md)).
- Every result carries a required `resultType` (`"complete"` or `"input_required"`).
- `tools/list` results carry required `ttlMs` and `cacheScope`, and servers SHOULD return tools in a
  deterministic order ([tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md)).
- Servers MUST NOT send JSON-RPC requests on stdout. Anything they used to ask the client for goes through an
  `input_required` result and a client retry ([stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio.md),
  [MRTR](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr.md)).
- Error codes `-32020` to `-32099` are reserved for the spec. `-32022` is `UnsupportedProtocolVersion`, with
  `data: { supported: [...], requested }`.
- Tasks moved out of core into the `io.modelcontextprotocol/tasks` extension.

### 2.3 What a stdio server must answer, by era

Framing is the same in every revision: one JSON-RPC message per line on stdout, no embedded newlines, nothing
on stdout that is not a valid message, optional free-form text on stderr, exit when stdin closes
([2025-11-25 stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports.md),
[2026-07-28 stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio.md)).
`2025-06-18` removed JSON-RPC batching; `2025-03-26` still required receiving batches
([2025-03-26 basic](https://modelcontextprotocol.io/specification/2025-03-26/basic/index.md)).

| Item | Legacy (`2024-11-05` to `2025-11-25`) | Modern (`2026-07-28`) |
|---|---|---|
| Opening | Client sends `initialize`; server MUST answer with the same version if supported, else another it supports; client then sends `notifications/initialized` ([lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle.md)) | No handshake. `server/discover` is optional for clients, mandatory for servers |
| `ping` | Receiver MUST answer promptly with `{}` ([ping](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/ping.md)) | Removed |
| `tools/list` | Required if `tools` capability is declared. Pagination optional | Same, plus `resultType`, `ttlMs`, `cacheScope` |
| `tools/call` | Required. Unknown tool: JSON-RPC `-32602`. Input validation failure: tool result with `isError: true` | Same, plus `resultType: "complete"` |
| Cancellation | `notifications/cancelled { requestId }`. Receivers SHOULD stop and not respond; MAY ignore unknown or finished requests ([cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation.md)) | On stdio the client MUST send it. Server SHOULD stop and MUST NOT send further messages for that request ([cancellation](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation.md)) |
| Progress | Optional. Client puts `progressToken` in `_meta`; `progress` MUST increase; notifications stop after the response ([progress](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress.md)) | Same ([progress](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/progress.md)) |
| Logging | Only if the server declares the `logging` capability; then `logging/setLevel` | Deprecated; only with per-request `logLevel` |
| Unknown protocol version | `initialize` answered with another supported version | `-32022 UnsupportedProtocolVersion` on every request |
| Unknown method | `-32601` | `-32601` |

A server that declares only `capabilities: { tools: {} }` has no obligation for resources, prompts, logging,
completion or sampling. Whether `subscriptions/listen` is required for a modern server that declares no
`listChanged` is not stated (§9).

### 2.4 Speaking both eras

The spec allows it and defines it ([versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning.md)):

- A server MAY implement both. A request with modern `_meta` is served statelessly; an `initialize` selects
  legacy semantics for that stdio process. A dual-era server MAY serve both concurrently.
- Clients that support both SHOULD send `server/discover` first on stdio. A `DiscoverResult` or a recognized
  modern error means modern. Any other error, or silence past a timeout, means legacy and the client falls
  back to `initialize`. The fallback MUST NOT be keyed to one error code.
- A modern-only server SHOULD name its supported versions in the error it returns to `initialize`.
- Compatibility matrix: modern client with legacy server fails; legacy client with modern-only server fails
  ("Legacy clients have no fall-forward mechanism"); every other pairing works, including legacy client with
  dual-era server.

### 2.5 `outputSchema`, `structuredContent`, annotations

- **Annotations.** `ToolAnnotations` came in `2025-03-26`. Fields and spec defaults: `title`; `readOnlyHint`
  (false); `destructiveHint` (true, meaningful only when not read-only); `idempotentHint` (false);
  `openWorldHint` (true). The schema says they are hints and that clients "should never make tool use decisions
  based on `ToolAnnotations` received from untrusted servers"
  ([2026-07-28 schema](https://modelcontextprotocol.io/specification/2026-07-28/schema.md#toolannotations)). The
  tools page repeats that clients MUST treat annotations as untrusted unless the server is trusted.
- **Structured output.** `outputSchema` and `structuredContent` came in `2025-06-18`. In `2025-11-25` the schema
  restricts the `outputSchema` root to `type: "object"` and `structuredContent` to an object
  ([2025-11-25 schema](https://modelcontextprotocol.io/specification/2025-11-25/schema.md)). `2026-07-28` loosens
  both: any JSON Schema 2020-12 keywords, and `structuredContent` may be any JSON value (SEP-2106, changelog
  minor change 10).
- **Rules that hold in both.** If `outputSchema` is present the server MUST return conforming
  `structuredContent` and clients SHOULD validate it. A tool that returns structured content SHOULD also return
  the serialized JSON in a text content block.
- **Tool errors.** Protocol errors (unknown tool, malformed request) are JSON-RPC errors. Execution errors,
  including input validation, are results with `isError: true` so a model can retry
  ([tools, error handling](https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md#error-handling)).
- **Names.** SHOULD be 1 to 128 characters from `A-Za-z0-9_-.`.
- **No-argument tools.** `inputSchema` MUST be an object schema; the spec recommends
  `{ "type": "object", "additionalProperties": false }`.

## 3. Sources and method

| ID | Source |
|---|---|
| S1 | MCP specification pages (`.md` form) for `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`, `2026-07-28`, saved from `modelcontextprotocol.io/llms.txt` |
| S2 | [`modelcontextprotocol/typescript-sdk`](https://github.com/modelcontextprotocol/typescript-sdk) `main` at `afbf9de` (2026-12-08, v2.5.0) and tag `1.32.2`; package `package.json`, `docs/protocol-versions.md`, `docs/serving/stdio.md`, `packages/core-internal/src/shared/protocol.ts` |
| S3 | npm registry: `npm view`, `npm ls`, downloads API (`api.npmjs.org/downloads/point/last-week`) |
| S4 | Client sources: [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), [`openai/codex`](https://github.com/openai/codex) at `12bf890`, [`can1357/oh-my-pi`](https://github.com/can1357/oh-my-pi) docs, [`earendil-works/pi`](https://github.com/earendil-works/pi) `packages/mcp/README.md`, Cursor forum thread, Kiro changelog |
| S5 | Local measurements in `/tmp/mcp-measure` (scripts in §10) |

Measurement steps:

1. Fresh `npm i` of each SDK line in an empty directory. Install size is the sum of apparent file sizes under
   `node_modules`. `du -sk` reports larger numbers because of block rounding (v2 19,720 KB, v1 26,992 KB).
   Package counts are unique `name@version` entries under `node_modules`.
2. Server entry points registering the same two tools (`echo` with `inputSchema`, `outputSchema`,
   `structuredContent`, annotations `readOnlyHint: true, openWorldHint: true`; `slow` with progress and abort
   handling). SDK v2 uses `McpServer` + `serveStdio`; SDK v1 uses `McpServer` + `StdioServerTransport`; the
   hand-rolled prototype uses `node:readline` and `JSON.stringify`.
3. Bundled each entry with the repo's esbuild (0.28.2: `bundle`, `platform: node`, `format: esm`,
   `target: node22`), unminified and minified, the same options as `scripts/build-cli.mjs` minus the `external`
   list. gzip is level 9.
4. Peak RSS and time to first response: `/usr/bin/time -l node <entry>`, send one `initialize`, wait 0.7 s,
   close stdin, read "maximum resident set size". Seven runs each, median reported. The time includes the
   `/usr/bin/time` wrapper start in every row.
5. Behavior probes: a driver spawned each server with Node 22, sent the messages listed in §6, and recorded the
   replies, stderr, and RSS from `ps` after the run.

## 4. SDK facts

### 4.1 Two live lines

- `main` is v2: packages `@modelcontextprotocol/server`, `client`, `core`, `server-legacy`, `codemod`, plus
  `node`, `express`, `hono`, `fastify` middleware. Its README says it implements `2026-07-28` and calls it "the
  stable release line". v1 `@modelcontextprotocol/sdk` lives on the `v1.x` branch and "continues to receive bug
  fixes and security updates for at least six months after the v2 release (2026-07-27)"
  ([README](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/README.md)).
- npm: `@modelcontextprotocol/server` `2.0.0-alpha.1` on 2026-04-01, `2.0.0` on 2026-07-27, latest `2.5.0` on 2026-12-08
  (minor releases 2.1.0 on 2026-09-23, 2.2.0 on 2026-09-28, 2.3.0 on 2026-10-02, 2.4.0 on 2026-10-23).
  `@modelcontextprotocol/sdk` latest `1.32.2` on 2026-10-23; `1.30.0` is dated 2026-07-27. Last-week downloads
  (2026-12-01 to 2026-12-07): `sdk` 100,347,264, `server` 39,398,750 (registry).
- Tool schemas in v2 use [Standard Schema](https://standardschema.dev/): "bring Zod v4, Valibot, ArkType, or
  any compatible library". `fromJsonSchema(schema)` takes raw JSON Schema; its default validator on Node is the
  AJV validator, which `npm ls` shows is not a separate dependency (the installed tree has 4 packages).

### 4.2 What serves which era

From [`docs/protocol-versions.md`](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/protocol-versions.md)
and the probes in §6:

- v2 `serveStdio(factory)` from `@modelcontextprotocol/server/stdio` serves both eras unless
  `legacy: 'reject'` is passed. "The opening exchange pins the connection's era", so one process serves one era.
- The v2 `Client` defaults to the legacy `initialize` handshake. `versionNegotiation: { mode: 'auto' }` probes
  with `server/discover` first, and its docs warn: "Do not default a spawn-per-invocation CLI tool to `'auto'`"
  because on stdio a legacy server that never answers stalls `connect()` for the probe timeout and the probe
  spawns an extra short-lived process.
- v1 `LATEST_PROTOCOL_VERSION` is `2025-11-25` (`src/types.ts` at tag `1.32.2`). A v1 server answered
  `server/discover` with `-32601` and accepted `initialize` (§6).
- In the 2025 era the SDK wraps non-object `structuredContent` as `{result: ...}` on the wire; on `2026-07-28`
  it passes through unchanged (`packages/server/src/server/server.ts`, comment above `projectCallToolResult`).

### 4.3 Dependency tree (measured)

```text
@modelcontextprotocol/server@2.5.0        7,306,438 B unpacked (registry), 117 files
├── @modelcontextprotocol/core@2.5.0      1,370,864 B
│   └── zod@4.6.7
├── @opentelemetry/api@1.9.1
└── zod@4.6.7                             6,004 KiB installed
```

- v2 installed size by part: `server` 7,135 KiB, `zod` 6,004 KiB, `core` 1,338 KiB, `@opentelemetry/api` 977 KiB.
  Inside the `server` and `core` `dist/` directories: 4,714 KiB source maps, 1,553 KiB type declarations,
  1,120 KiB `.cjs` copies, 1,052 KiB `.mjs`.
- v1 declares 17 direct dependencies, among them `express`, `hono`, `@hono/node-server`, `cors`,
  `express-rate-limit`, `jose`, `ajv`, `ajv-formats`, `eventsource`, `cross-spawn`, `zod`,
  `zod-to-json-schema`, and a non-optional peer on `zod ^3.25 || ^4.0`. `npm ls` shows 93 unique packages.
  `@cfworker/json-schema` (optional peer) is not installed.
- The current repo `package-lock.json` has no `zod`, `ajv`, `express`, `hono` or `@opentelemetry` entries (checked
  with `jq` on master). Its four runtime dependencies are `defuddle`, `linkedom`, `turndown`, `unpdf`
  ([page extraction note](./page-extraction-stack.md): 14,352 KiB, 30 packages together).
- No `*.node` files and no `hasInstallScript` entries in either lockfile. `npm i` reported 0 vulnerabilities for
  both on 2026-12-09.
- Licenses: v2 packages are Apache-2.0; v1 is MIT. The repo is MIT. The page-extraction note already records
  that Apache-2.0 code bundled into `dist/cli.mjs` means carrying its license text.
- ADR 0005 keeps `defuddle`, `linkedom`, `turndown`, `unpdf` external in `dist/cli.mjs`
  (`scripts/build-cli.mjs`). The bundle sizes above are for standalone entries; adding either SDK to
  `dist/cli.mjs`, bundled or external, was not built (§9).

## 5. Which clients need which revision

State on 2026-12-09, from first-party sources where one exists. "Needs" means the oldest revision the client
can speak when it connects to a server that offers it.

| Client | Revisions it speaks | Behavior when the server is dual-era | Source |
|---|---|---|---|
| Claude Code | `2026-07-28` (v2 runtime on MCP TS SDK 2.0) and earlier (v1 runtime on SDK 1.x) | v2 runtime asks HTTP and stdio servers whether they support the newer revision and uses it with those that do; every other server is connected "as v1 does". It "can skip asking a stdio server for 7 days, for example after the server exits when asked". Env: `MCP_SDK_GENERATION=v1\|v2`, `MCP_PROTOCOL_NEGOTIATION=auto\|legacy`. The v2 runtime is used on Claude Code v2.1.232 or later in sessions that fetch feature flags, and by default on v2.1.274 or later in sessions that do not | [Claude Code MCP docs, "MCP client runtimes"](https://code.claude.com/docs/en/mcp) |
| Claude (hosted products) | Anthropic's release post (2026-07-28) says support "is being rolled out across Claude products" and "is rolling out across Claude products soon" | Not stated | [claude.com article](https://claude.com/resources/articles/bringing-mcp-2026-07-28-to-claude) |
| Codex CLI | Default `Legacy`: `initialize`, preferred version `2025-06-18`. `2026-07-28` behind feature `mcp_2026_07_28` (`Stage::UnderDevelopment`, `default_enabled: false`). With it on, lifecycle is `Auto` (probe, fall back to legacy), but a stdio server without a `CODEX_MCP_PROTOCOL_VERSION` value stays `Legacy` unless the `DiscoverLocalStdio` mode is selected | Stays on legacy with default settings | [`protocol_mode.rs`](https://github.com/openai/codex/blob/12bf890/codex-rs/rmcp-client/src/protocol_mode.rs), [`features/src/lib.rs`](https://github.com/openai/codex/blob/12bf890/codex-rs/features/src/lib.rs) |
| Cursor | A reply on the Cursor forum (2026-09-21, author "Colin", affiliation not confirmed) says it "currently supports MCP protocol revisions 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 for remote servers", gives "no timeline" for `2026-07-28`, and says a modern-only server cannot be reached; the workaround is a dual-era server. A 2026-11-17 follow-up asks again; no reply is visible on the fetched page. That thread covers HTTP servers; stdio was not stated | Connects only through `initialize` | [forum thread](https://forum.cursor.com/t/mcp-client-cannot-connect-to-modern-only-2026-07-28-streamable-http-servers-legacy-initialize-rejected/172536) |
| Kiro IDE | Changelog 1.0.395: "adds support for the latest MCP protocol revision". It does not name the revision | Not stated | [Kiro changelog](https://kiro.dev/changelog/ide/1-0-395/) |
| omp (oh-my-pi) | "speaks MCP revision `2026-07-28` and falls back to the `initialize` handshake of `2025-11-25` and earlier. It detects which one your server speaks and remembers it." A legacy server gets one process per omp session; a modern server shares one process | Detects and remembers | [`mcp-authoring.mdx`](https://github.com/can1357/oh-my-pi/blob/main/site/src/routes/docs/pages/mcp-authoring.mdx) |
| pi (reference only, in-process per the map) | Own client, no official SDK dependency. Sends `initialize` first; only when a server rejects it does it send `server/discover`. "Some stdio servers that only speak `2026-07-28` exit after rejecting `initialize`" so pi's coding agent connects those with `protocol: "2026-07-28"` | n/a | [`packages/mcp/README.md`](https://github.com/earendil-works/pi/blob/main/packages/mcp/README.md) |

Reading the table: a server that serves only `2026-07-28` cannot be reached by Cursor, by Codex with default
settings, or by any client built on SDK v1 or on the v2 `Client` with its default mode. A server that serves
only legacy is reached by every client above, because each keeps the `initialize` path. Claude Code and omp
probe with `server/discover` first on stdio, so a legacy-only server must not exit or stall when it receives it
(an unknown method returning `-32601` is what both SDK lines do, §6).

## 6. Measured behavior

### 6.1 Probes

Messages sent to each server: legacy opening (`initialize` for `2025-11-25`, `notifications/initialized`,
`ping`, `tools/list`, `tools/call`) and modern opening (`server/discover` with `_meta`, then the same calls
with `_meta`). Replies are summarized; "pinned" means the era chosen by the first message.

| Probe | SDK v2 `serveStdio` | SDK v1 | Hand-rolled |
|---|---|---|---|
| `initialize` as first message | answers `protocolVersion: "2025-11-25"`, `tools: { listChanged: true }` | same | answers |
| `server/discover` on a legacy-pinned process | `-32601 Method not found` | `-32601` | answers (it accepts both) |
| `server/discover` as first message | answers: `supportedVersions: ["2026-07-28"]`, `resultType`, `ttlMs: 0`, `cacheScope: "private"`, `serverInfo` in `_meta` | `-32601` | answers |
| `initialize` on a modern-pinned process | `-32022` with `data: { supported: ["2026-07-28"], requested: "2025-11-25" }` | answers (no era pinning) | answers |
| `ping`, legacy | `{}` | `{}` | `{}` |
| `ping` after a modern opening | `-32601` | `{}` (no era pinning) | `{}` (not removed in the prototype) |
| `tools/list` | tools with `inputSchema` (`$schema` 2020-12) and `outputSchema`, annotations preserved | same, `$schema` draft-07, extra `execution: { taskSupport: "forbidden" }` | as written |
| `tools/call` valid | `content` text plus `structuredContent` | same | same |
| `tools/call` wrong argument type | result `isError: true`, "Input validation error: Invalid arguments for tool echo: text: Invalid input: expected string, received number" | result `isError: true`, text begins "MCP error -32602:" | result `isError: true` (hand-written check) |
| `tools/call` unknown tool | JSON-RPC error `-32602 Tool nope not found` | result `isError: true`, "MCP error -32602: Tool nope not found" (not a JSON-RPC error) | JSON-RPC error `-32602` |
| Unknown method | `-32601` | `-32601` | `-32601` |
| Modern request without `_meta` | `-32602` naming the missing `_meta` fields | accepted (v1 ignores `_meta`) | accepted (prototype omission) |
| Modern request with `protocolVersion: "1900-01-01"` | **returned a normal result**, not `-32022` | accepted | accepted (prototype omission) |
| Cancel `slow` (20 x 100 ms) 450 ms after the call | handler saw the abort, 5 progress notifications sent, no response | same | same |
| Progress | `notifications/progress` reached the client with the `progressToken` | same | same |
| RSS after the full probe run (`ps`) | 71 to 72 MB | 68.5 MB | 39 to 42 MB |

Time to first response, peak RSS and bundle sizes are in §1 and §6.2.

### 6.2 Size, start time and memory

All Node 22.23.5, median of 7 runs, one `initialize` answered, then stdin closed.

| Variant | First response | Peak RSS |
|---|---|---|
| bare `node -e 0` | n/a | 37.9 MB |
| hand-rolled, source | 54 ms | 41.0 MB |
| hand-rolled, minified bundle | 57 ms | 41.1 MB |
| SDK v2 from `node_modules` | 109 ms | 68.8 MB |
| SDK v2 bundle (unminified / minified) | 83 ms / 80 ms | 62.3 MB / 60.5 MB |
| SDK v1 from `node_modules` | 107 ms | 66.9 MB |
| SDK v1 bundle (unminified / minified) | 84 ms / 85 ms | 65.4 MB / 63.3 MB |

Import only (`await import(...)` in a fresh Node 22 process, 3 runs): `@modelcontextprotocol/server` plus
`/stdio` 45 ms (one run 85 ms), +28 MB RSS; v1 `server/mcp.js` plus `server/stdio.js` 46 ms (one run 86 ms),
+27 MB; `zod/v4` alone 17 ms, +14.2 MB. So about half of the SDK's import-time memory is `zod`.

Largest contributors to the unminified bundles (esbuild metafile `bytesInOutput`):

- v2: `@modelcontextprotocol/server` 586 KB, `zod` 201 KB, `core` 27 KB, `@opentelemetry/api` 27 KB.
- v1: `zod` 850 KB, `ajv` 207 KB, `@modelcontextprotocol/sdk` 157 KB, `fast-uri` 44 KB, `zod-to-json-schema` 39 KB.

esbuild emitted no warnings. The v2 and v1 bundles were not run from a directory without `node_modules`.

### 6.3 Lines of code

The hand-rolled prototype (`/tmp/mcp-measure/handrolled/server.mjs`, not committed) is 94 lines including two
tools, both eras, progress, and cancellation. The equivalent SDK entry points, with the same two tools, are 22 lines (v2) and 20 lines
(v1), because validation, schema conversion and framing are inside the library. The `echo`-only versions in §10
are 14 and 10 lines.

### 6.4 What the prototype leaves out

It is a measurement aid, not a proposal. Compared with SDK v2 it does not:

- validate `_meta` on modern requests (`-32602` for missing fields) or return `-32022` for an unsupported
  version;
- validate tool arguments against the `inputSchema` (it type-checks one field by hand);
- generate JSON Schema from a schema library; the two schemas are literals;
- handle JSON-RPC edge cases beyond a parse error (non-object messages, `id: null`, duplicate ids);
- implement `subscriptions/listen` or the `input_required` result;
- cap message size or concurrency.

The official conformance suite was not run against it.

## 7. Notes that touch the map's other tickets

- **Client timeouts.** `DEFAULT_REQUEST_TIMEOUT_MSEC` is 60,000 in both SDK lines (v2
  `packages/core-internal/src/shared/protocol.ts:114`, v1 `src/shared/protocol.ts:106`). `resetTimeoutOnProgress`
  defaults to `false` in both. A client built on either SDK that does not pass `timeout` or
  `resetTimeoutOnProgress: true` abandons a call at 60 s. The map's `standard` wall clock is about 60 s and `deep` about 120 s, so
  `deep` would time out on such a client. The spec says implementations SHOULD set timeouts and MAY reset them on
  progress, and SHOULD cap total time ([cancellation, timeouts](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation.md)).
  The timeouts of Claude Code, Codex, Cursor, Kiro and omp were not checked.
- **Tasks.** Long-running calls have an official extension, `io.modelcontextprotocol/tasks`, negotiated through
  `capabilities.extensions`. Whether any client above supports it was not checked. Claude Code's docs say MCP
  tasks need a `2026-07-28` connection and are enabled per session type.
- **Output size.** The spec has no size limit for `tools/call` results. Client limits were not checked.
- **Pagination.** `tools/list` supports `cursor` and `nextCursor`; a server with 4 to 5 tools needs neither.
- **Annotations.** The map's tools are read-only and reach the open web, which maps to `readOnlyHint: true` and
  `openWorldHint: true` (the spec default for `openWorldHint` is already `true`, for `readOnlyHint` `false`).
  Which clients use them, for example to skip approval prompts, was not checked.

## 8. Comparison and risks

This table states costs and risks. It does not rank the options.

| | A. SDK v2 | B. SDK v1 | C. Hand-rolled |
|---|---|---|---|
| Serves `2026-07-28` | yes | no | yes, owner writes it |
| Serves `2025-11-25` and earlier | yes (default) | yes | yes, owner writes it |
| Reachable by Cursor, default Codex, v1-based clients | yes (dual-era default) | yes | yes, if legacy path is kept |
| Reachable by modern-only probing | yes | no (`-32601`, clients fall back to `initialize`) | yes |
| New runtime dependencies | `zod`, `@opentelemetry/api`, core, server | 93 packages | none |
| Added install size | about 15.1 MiB | about 16.6 MiB | 0 |
| Added peak RSS over the prototype (41.0 MB) | +19 to +28 MB | +22 to +26 MB | n/a |
| Added time to first reply over the prototype (54 ms) | +26 to +55 ms | +31 to +53 ms | n/a |
| Node floor | 20 (repo needs 22: fine) | 18 | n/a |
| License notice to carry | Apache-2.0 | MIT | none |
| Churn risk | `2.0.0` on 2026-07-27, then 2.1 to 2.5 (five minors) by 2026-12-08, after alpha builds from 2026-04-01; behavior differs per era (ping, logging, discover) | v1 gets security fixes for "at least six months" after 2026-07-27, so not before 2027-01-27 | spec changes land in this repo: next spec 2027-03-30, `tools/call` result redesign, possible HTTP-over-stdio |
| Spec conformance work | done upstream, but observed gap in §6.1 (unsupported version accepted on a pinned connection) | upstream, legacy only | owner's; no conformance run yet |
| Argument validation and JSON Schema generation | library (zod and AJV) | library | owner's |
| Behavior differences seen | unknown tool is a JSON-RPC error (matches spec text) | unknown tool is an `isError` result | whatever is written |
| Code the repo owns (two tools, as measured) | 22 lines of wiring | 20 lines | 94 lines for the measured subset, more for full validation |
| Idle ceiling test (map) | has to set the ceiling above about 70 MB RSS on this machine | above about 68 MB | can sit near 41 MB |

Precedent: pi's own MCP client (`packages/mcp`) is hand-rolled and states that it does not depend on the
official SDK. That is a client, and it carries its own era-detection logic and a note about stdio servers that
exit on `initialize`.

## 9. What could not be verified

- **Conformance.** No official conformance suite run against SDK v2, SDK v1 or the prototype. SDK tier claims
  come from the SDK repo and the MCP site, not from a run.
- **The prototype's completeness.** Section 6.4 lists what it omits. A spec-complete loop was not written, so
  the "hand-rolled" size is a lower bound.
- **`subscriptions/listen`.** The `2026-07-28` overview says implementations MUST support "the message
  patterns", which include subscribe and notify. Whether a server that declares no `listChanged` or resource
  capability must answer `subscriptions/listen` is not stated on the pages read. SDK v2 behavior for this
  request was not probed.
- **v2 unsupported-version result.** On a modern-pinned stdio connection SDK v2 answered a `tools/list` with
  `protocolVersion: "1900-01-01"` with a normal result. The spec says servers MUST return `-32022`. Whether the
  SDK checks per request on HTTP only, or this is a bug, was not investigated. One probe, one SDK version.
- **Clients.** Kiro's revision is not named. The Cursor statement is one forum reply, dated 2026-09-21, covers
  remote servers, and may be out of date. Hosted Claude products, VS Code Copilot, Windsurf, Gemini CLI and
  others were not checked. Codex was read at one commit of `main`; released builds may differ. No client was run
  against the prototype or the SDK servers.
- **Client use of results.** Which clients render `structuredContent` rather than `content`, validate it against
  `outputSchema`, or act on `readOnlyHint` and `openWorldHint` was not checked.
- **Timeouts and size limits** of non-TS-SDK clients (§7).
- **Memory under load.** Numbers are idle after one handshake with two trivial tools. They exclude this
  package's own code, Engines, fetch dependencies and a real `deep_research` run.
- **Integration.** Neither SDK was wired into `src/` or built into `dist/cli.mjs`; the bundles are standalone.
  Lazy loading behind a `pi-research mcp` subcommand was not tested. The idle ceiling test the map wants was not
  written.
- **Platforms.** macOS arm64 and Node 22.23.5 only. Linux, Windows (stdio newline handling, process shutdown),
  and Node 24 were not measured. The 85 ms outliers in the import runs suggest a cold cache on the first run;
  I did not repeat enough to say.
- **Security review.** `npm i` reported 0 vulnerabilities on 2026-12-09. SDK advisory history and the
  `@opentelemetry/api` global-registration side effects were not reviewed.
- **Draft revision and the next release** (2027-03-30) were not read beyond the roadmap page.
- **HTTP-over-stdio.** The roadmap names it; its status, and whether it would change stdio framing, is unknown.
- Weekly download counts are one week of registry data.

## 10. Reproducing

Scratch directory `/tmp/mcp-measure` (not committed):

```sh
mkdir v2 v1 node22
(cd v2 && npm init -y && npm pkg set type=module && npm i @modelcontextprotocol/server@2.5.0)
(cd v1 && npm init -y && npm pkg set type=module && npm i @modelcontextprotocol/sdk@1.32.2)
(cd node22 && npm init -y && npm i node@22)          # node22/node_modules/.bin/node
# apparent size: sum of `stat -f %z` over node_modules; packages: unique name@version
# entries: v2/server.mjs, v1/server.mjs, handrolled/server.mjs (echo + slow tools, annotations, outputSchema)
# bundle: esbuild.build({ bundle, platform: "node", format: "esm", target: "node22", minify: false|true })
# peak RSS: /usr/bin/time -l node22/node_modules/.bin/node <entry>   (stdin: one initialize, then EOF)
```

v2 entry:

```js
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
serveStdio(() => {
  const s = new McpServer({ name: "sdkv2", version: "0.0.1" });
  s.registerTool("echo", {
    description: "Echo text back.",
    inputSchema: z.object({ text: z.string() }),
    outputSchema: z.object({ text: z.string() }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async ({ text }) => ({ content: [{ type: "text", text: JSON.stringify({ text }) }], structuredContent: { text } }));
  return s;
});
```

v1 entry:

```js
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const s = new McpServer({ name: "sdkv1", version: "0.0.1" });
s.registerTool("echo", {
  description: "Echo text back.",
  inputSchema: { text: z.string() },
  outputSchema: { text: z.string() },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, async ({ text }) => ({ content: [{ type: "text", text: JSON.stringify({ text }) }], structuredContent: { text } }));
await s.connect(new StdioServerTransport());
```

Modern-era probe message (the shape the driver sent):

```json
{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"drv","version":"1"}}}}
```
