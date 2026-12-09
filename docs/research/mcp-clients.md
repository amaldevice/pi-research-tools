# How MCP clients treat tool output, progress, and timeouts

Ticket: [amaldevice/pi-research-tools#97](https://github.com/amaldevice/pi-research-tools/issues/97)
("Research: how MCP clients handle tool output size, progress, and timeouts"), child of map #95, blocks #103.

Question: how do Claude Code, Kiro, Cursor, Codex, and omp treat an MCP tool result and a long-running call?
For each client: output size limits and truncation, whether `structuredContent` or `content` reaches the
model, whether progress notifications reset the request timeout, default request timeouts, how a stdio
server is launched and restarted, how many tool schemas load into the prompt, and the config snippet for
adding a stdio server. Pi's own MCP client is included for comparison. This note reports facts and does not
decide anything.

Everything below was read on 2026-12-09 from primary sources only: each vendor's documentation and, where the
source is public, the source repo at a pinned commit. Section 8 lists every claim that could not be
confirmed from a primary source. Nothing in the repo was modified.

## 1. TL;DR

| | Claude Code | Kiro | Cursor | Codex CLI | omp | pi (comparison) |
|---|---|---|---|---|---|---|
| Output limit | 25,000 tokens (`MAX_MCP_OUTPUT_TOKENS`); also 50,000 chars for text | not documented | not documented | model budget, 10,000 tokens in the bundled model list; per-tool `output_token_limit` | generic tool cap, applicability to MCP not confirmed | 20 KiB (`MCP_OUTPUT_MAX_BYTES`) |
| Over the limit | saved to a file, path replaces the result | not documented | not documented | middle cut, warning header | not confirmed | middle cut, full text saved to a temp file |
| Reaches the model | not documented | not documented | not documented | `structuredContent` JSON if non-null, else `content` | `content`, plus `structuredContent` as a fenced JSON block | `content` if non-empty, else `structuredContent` JSON |
| Progress resets timeout | no for wall clock; yes for idle timer | not documented | not documented | no (progress is only logged) | yes, capped by `maxTotalMs` when a timeout is configured | yes, no cap |
| Default tool-call timeout | about 28 hours wall clock (`MCP_TOOL_TIMEOUT`), 30 min idle for stdio | 120 s `requestTimeout` (CLI only) | not documented | docs 60 s, code 300 s | 600 s, progress extends to 3,600 s | 60 s |
| Stdio launch | `command` + `args` + `env`, sets `CLAUDE_PROJECT_DIR` | `command` + `args` + `env` | `command` + `args` + `env` + `envFile` | `command` + `args` + `env` + `env_vars` + `cwd`, allowlisted env | `command` + `args` + `env` + `cwd`, parent env inherited | `command` + `args` + `env` + `cwd`, parent env inherited |
| Stdio restart | interactive: manual Reconnect; `-p` and SDK: next tool call | hot-reload on save, manual Reconnect | not documented | not confirmed | crash guard, next request restarts | reconnects on the next call |
| Tool schemas in prompt | deferred behind tool search by default | deferred (IDE 1.3+, CLI V3 2.31+) | not documented | deferred when tool search is available | all top level by default | `codemode` hides them by default |
| Config file | `.mcp.json`, `~/.claude.json` | `.kiro/settings/mcp.json`, `~/.kiro/settings/mcp.json` | `.cursor/mcp.json`, `~/.cursor/mcp.json` | `~/.codex/config.toml`, `.codex/config.toml` | `.omp/mcp.json`, `~/.omp/agent/mcp.json` | `.pi/mcp.json`, `~/.pi/agent/mcp.json` |

Two things in the sources contradict each other and are reported as found, not resolved: Codex's docs say
`tool_timeout_sec` defaults to 60 and `startup_timeout_sec` to 10, but the code constants are 300 and 30
(§4.4). Cursor's documentation URLs now redirect to `docs.grok.com` (§4.3).

## 2. Sources and method

| ID | Source |
|---|---|
| S1 | Claude Code docs: [MCP](https://code.claude.com/docs/en/mcp), [environment variables](https://code.claude.com/docs/en/env-vars) (fetched as `.md`) |
| S2 | Kiro docs: [MCP](https://kiro.dev/docs/mcp.md), [configuration](https://kiro.dev/docs/mcp/configuration.md), [usage](https://kiro.dev/docs/mcp/usage.md), [tool search](https://kiro.dev/docs/mcp/tool-search.md), [agent configuration reference](https://kiro.dev/docs/custom-agents/configuration-reference.md), [settings](https://kiro.dev/docs/reference/settings.md) |
| S3 | Cursor docs URLs (`cursor.com/docs/context/mcp`, `/docs/mcp`, `/docs/cli/mcp`), which redirect to [docs.grok.com MCP (Agents Window)](https://docs.grok.com/build/agents-window/mcp.md), [MCP servers (Terminal UI)](https://docs.grok.com/build/features/mcp-servers.md) and [MCP help](https://docs.grok.com/build/agents-window/help/customization/mcp.md) |
| S4 | Codex docs: [MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) (redirect target of `developers.openai.com/codex/mcp`) |
| S5 | Codex source, [`openai/codex` at `12bf890`](https://github.com/openai/codex/tree/12bf8906b756512aac0102d76b2048c5b9a06dec) (`main`, 2026-12-09), paths under `codex-rs/` |
| S6 | omp docs and source, [`can1357/oh-my-pi` at `9ef6e82`](https://github.com/can1357/oh-my-pi/tree/9ef6e82520aa3cc5a7265a1be076e43a1232956b) (default branch, 2026-12-09), paths under `packages/coding-agent/` |
| S7 | pi docs and source, [`earendil-works/pi` at `10724db`](https://github.com/earendil-works/pi/tree/10724db88fff5a336949d1d6619005a3b5bf7f0f) (`main`, 2026-12-08) |

Method. Vendor docs were fetched as Markdown and searched for each topic. Source repos were cloned with
`--depth 1` at the commits above and read directly, so source citations carry line numbers at that commit.
Claude Code's MCP page (191 KB) was read by section, not end to end. Third-party write-ups and forum posts
were not used. Kiro, Claude Code and Cursor are closed source (Claude Code's repo holds issues and a
changelog only), so those columns rest on docs.

Pi's MCP code is on `main` at the commit above (`packages/mcp/`, `packages/codemode/`,
`packages/coding-agent/docs/mcp.md`, `docs/codemode.md`). The PR that introduced it,
[#10040](https://github.com/earendil-works/pi/pull/10040), shows as closed with `merged_at: null`. I did not
determine which commit put the files on `main`.

## 3. Per-client table

Each cell cites its source. "Not documented" means the pages listed in §2 do not say; it does not mean the
client lacks the behavior.

### 3.1 Claude Code (docs, S1)

| Topic | Finding | Source |
|---|---|---|
| Output limit and truncation | `MAX_MCP_OUTPUT_TOKENS` default 25,000 tokens. Transcript warning above a fixed 10,000 tokens. A successful result without image content over the limit is saved to a file under the session's `tool-results` directory and replaced by a message naming the path. Separate rule: a successful text result over 50,000 characters is saved to a file regardless of tokens, and `MAX_MCP_OUTPUT_TOKENS` does not change that. A tool can set `_meta["anthropic/maxResultSizeChars"]` in its `tools/list` entry, up to a hard ceiling of 500,000 characters. `isError: true` text over about 11,000 characters keeps its first 5,000 and last 5,000. HTTP/SSE response bodies over 16 MiB fail the request. | [MCP output limits and warnings](https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings), [raise the limit for a specific tool](https://code.claude.com/docs/en/mcp#raise-the-limit-for-a-specific-tool), [`MAX_MCP_OUTPUT_TOKENS`](https://code.claude.com/docs/en/env-vars) |
| `structuredContent` vs `content` | Not documented. The MCP and env-var pages never mention `structuredContent` or `outputSchema` (searched both pages). | S1 |
| Progress and timeouts | Wall clock: "The per-server `timeout` is a hard wall-clock limit per tool call, and progress notifications from the server don't extend it." Idle timer: a call with "no response and no progress notification for the idle window" aborts, so progress does count as activity there. Idle window defaults to five minutes for HTTP/SSE/WebSocket/claude.ai connectors and 30 minutes for stdio. A call still running after two minutes (main conversation) moves to a background task (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`, default 120000, `0` turns it off). | [Time limits on MCP tool calls](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tool-calls), [automatic backgrounding](https://code.claude.com/docs/en/mcp#automatic-backgrounding-of-long-tool-calls), [`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`](https://code.claude.com/docs/en/env-vars) |
| Default timeouts and keys | `MCP_TOOL_TIMEOUT` (ms) default 100000000, about 28 hours. Per-server `"timeout"` (ms) in the `.mcp.json` entry overrides it for that server; values below 1000 are ignored. HTTP/SSE/connector servers also get a 60 s per-request timer; "Stdio and WebSocket servers have no per-request timer." Startup: `MCP_TIMEOUT` (ms) default 30000. | [`MCP_TOOL_TIMEOUT`, `MCP_TIMEOUT`](https://code.claude.com/docs/en/env-vars), [time limits](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tool-calls) |
| Launch | `claude mcp add [options] <name> -- <command> [args...]`; `--env KEY=value` repeatable. Claude Code sets `CLAUDE_PROJECT_DIR` in the server's environment. `${VAR}` and `${VAR:-default}` expand in `command`, `args`, `env`, `url`, `headers` of `.mcp.json`. Working directory and parent-env inheritance are not documented. Stop sequence on macOS/Linux: `SIGINT`, `SIGTERM` after 100 ms, `SIGKILL` after another 400 ms. | [Option 3: local stdio server](https://code.claude.com/docs/en/mcp#option-3-add-a-local-stdio-server), [how Claude Code stops a stdio server](https://code.claude.com/docs/en/mcp#how-claude-code-stops-a-stdio-server), [env expansion](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcp-json) |
| Restart | Interactive session: server marked failed; user selects Reconnect in `/mcp`. `claude -p` and Agent SDK: "Claude Code starts the server again the next time Claude calls one of the server's tools." A stdio server that fails on first connection is not retried (automatic retries are for HTTP/SSE). `/mcp reconnect all` needs v2.1.284 or later. | [Stdio servers that exit or fail to start](https://code.claude.com/docs/en/mcp#stdio-servers-that-exit-or-fail-to-start), [failed first connections](https://code.claude.com/docs/en/mcp#failed-first-connections) |
| Tool schemas in prompt | Deferred by default ("Unset or `true` defers MCP tools"): "Only tool names and server instructions load at session start." `ENABLE_TOOL_SEARCH=auto` defers once definitions reach 10% of the context window; `auto:N` sets the percentage; `false` loads all upfront. No fixed per-server tool cap. Tool search needs a model that supports it (Opus 4, Sonnet 4, Haiku 4.5 and later); earlier models load all tools upfront. Description caps: 4,096 chars upfront, 16,384 chars via search (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`, v2.1.280+). A tool can set `"anthropic/alwaysLoad": true` in `_meta`; a server can set `alwaysLoad`. | [Scale with MCP tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search), [configure tool search](https://code.claude.com/docs/en/mcp#configure-tool-search), [`ENABLE_TOOL_SEARCH`](https://code.claude.com/docs/en/env-vars) |
| Config snippet | CLI (user-visible default scope is local; `--scope project` writes `.mcp.json`, user scope lives in `~/.claude.json`). JSON below. | [Option 3](https://code.claude.com/docs/en/mcp#option-3-add-a-local-stdio-server), [add from JSON](https://code.claude.com/docs/en/mcp#add-mcp-servers-from-json-configuration), [scopes](https://code.claude.com/docs/en/mcp#mcp-installation-scopes) |

```bash
claude mcp add --env AIRTABLE_API_KEY=YOUR_KEY --transport stdio airtable \
  -- npx -y airtable-mcp-server
```

```json
{
  "mcpServers": {
    "local-weather": {
      "type": "stdio",
      "command": "/path/to/weather-cli",
      "args": ["--api-key", "abc123"],
      "env": { "CACHE_DIR": "/tmp" }
    }
  }
}
```

The JSON is the docs' `add-json` stdio entry placed inside the docs' `.mcp.json` `mcpServers` wrapper; the
two pieces are documented separately, the combination is mine. The docs show `"timeout": 600000` as a
per-server key in the same file.

### 3.2 Kiro (docs, S2)

Kiro IDE and Kiro CLI read the same user file, `~/.kiro/settings/mcp.json`. The timeout keys below are
documented for the CLI only. The MCP overview page is dated "Page updated: November 27, 2026"; the other pages
show no date.

| Topic | Finding | Source |
|---|---|---|
| Output limit and truncation | Not documented. The only size limit in the MCP pages is for tool definitions: a tool description over 10,000 characters "still works but may slow down responses". | [MCP overview, troubleshooting](https://kiro.dev/docs/mcp.md) |
| `structuredContent` vs `content` | Not documented (neither term appears on the configuration or usage pages). | [configuration](https://kiro.dev/docs/mcp/configuration.md), [usage](https://kiro.dev/docs/mcp/usage.md) |
| Progress and timeouts | Progress notifications are not mentioned anywhere I read. | S2 |
| Default timeouts and keys | Per server in the CLI agent config: `timeout` "Connection handshake timeout for stdio and HTTP servers in milliseconds (default: 60000)"; `requestTimeout` "Per-call request timeout in milliseconds (default: 120000)". V3 sessions (CLI 3.4.0+) also accept `timeoutMs`; if both are set `timeout` wins. CLI settings: `mcp.initTimeout` default 5000 ms, `mcp.noInteractiveTimeout` default 30000 ms. How `mcp.initTimeout` and per-server `timeout` interact is not documented. No IDE timeout key found. | [agent config reference, `mcpServers`](https://kiro.dev/docs/custom-agents/configuration-reference.md#mcpservers-field), [configuration](https://kiro.dev/docs/mcp/configuration.md), [settings](https://kiro.dev/docs/reference/settings.md#model-context-protocol-mcp) |
| Launch | Fields `command` (required), `args`, `env`. `env` values support `$` syntax and expand at runtime, but only for variables on the approved list ("Mcp Approved Env Vars"). Working directory and parent-env inheritance are not documented. Precedence: agent config over workspace over user. `mcpSandboxing` (default `false`) wraps local stdio servers in the shell sandbox; changing it restarts them. | [agent config reference](https://kiro.dev/docs/custom-agents/configuration-reference.md#mcpservers-field), [configuration](https://kiro.dev/docs/mcp/configuration.md), [sandbox](https://kiro.dev/docs/sandbox.md#wrap-stdio-mcp-servers) |
| Restart | Saving the config file reconnects; "Only changed servers restart." Manual server action "Reconnect - Restart the connection to the server." Crash behavior is not documented; troubleshooting only says "Try reconnecting the server." | [configuration, hot-reload](https://kiro.dev/docs/mcp/configuration.md), [usage, server-level actions](https://kiro.dev/docs/mcp/usage.md) |
| Tool schemas in prompt | Tool Search: "Kiro IDE 1.3 and later use Tool Search automatically. Local V3 sessions in Kiro CLI 2.31 and later use it by default." V3 "loads MCP tools on demand by default"; no V3 threshold is documented. In V2 it is opt-in (`toolSearch.enabled`) and activates when definitions cross 5% of the context window or 50,000 tokens (`toolSearch.minPct`, `toolSearch.minTokens`). The model gets "a compact list instead of every full tool definition". Tools with names over 64 characters or not matching `^[a-zA-Z][a-zA-Z0-9_]*$` are excluded. No tool-count cap documented. | [tool search](https://kiro.dev/docs/mcp/tool-search.md), [MCP overview, troubleshooting](https://kiro.dev/docs/mcp.md) |
| Config snippet | Files `.kiro/settings/mcp.json` (workspace) and `~/.kiro/settings/mcp.json` (user). | [configuration](https://kiro.dev/docs/mcp/configuration.md) |

```json
{
  "mcpServers": {
    "fetch": {
      "command": "uvx",
      "args": ["mcp-server-fetch"],
      "disabled": false
    }
  }
}
```

### 3.3 Cursor (docs, S3)

`cursor.com/docs/context/mcp` and `/docs/mcp` return HTTP 308 to `docs.grok.com/build/agents-window/mcp`, and
`/docs/cli/mcp` to `docs.grok.com/build/features/mcp-servers`. `cursor.com/docs` redirects to
`docs.grok.com/build`. Those pages name the product "Grok Build", but they read and document
`~/.cursor/mcp.json` and `.cursor/mcp.json`, link to `cursor.com/marketplace`, and mention the "legacy Cursor
CLI (`cursor-agent`)". I could not confirm from a primary source how this product relates to the Cursor editor
that users run today, so every Cursor row below is "what the redirect target documents", not a statement about
a specific Cursor build. No page carries a date.

| Topic | Finding | Source |
|---|---|---|
| Output limit and truncation | Not documented. The page says only that the response is shown "in chat with expandable views of arguments and responses". | [Agents Window MCP, tool response](https://docs.grok.com/build/agents-window/mcp.md) |
| `structuredContent` vs `content` | Not documented. The only content type described is `image` (base64). | same |
| Progress and timeouts | Not documented for the Agents Window. The Terminal UI page shows `startup_timeout_sec = 30 # default 30` and `tool_timeout_sec = 6000 # default 6000` in `~/.grok/config.toml`, which is that product's own config file, not `mcp.json`. FAQ on failures: "The tool call is marked as failed." No retry is described. | [Terminal UI MCP servers](https://docs.grok.com/build/features/mcp-servers.md), [Agents Window FAQ](https://docs.grok.com/build/agents-window/mcp.md) |
| Launch | STDIO fields: `type`, `command` ("Must be available on your system path or contain its full path"), `args`, `env`, `envFile` (STDIO only). Interpolation in `command`, `args`, `env`, `url`, `headers`: `${env:NAME}`, `${userHome}`, `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}`. `cwd` and parent-env inheritance are not documented. | [STDIO server configuration](https://docs.grok.com/build/agents-window/mcp.md), [config interpolation](https://docs.grok.com/build/agents-window/mcp.md) |
| Restart | Not documented beyond "Grok Build isolates server failures to prevent one server from affecting others" and "restart Grok Build" after saving `mcp.json`. | [MCP help](https://docs.grok.com/build/agents-window/help/customization/mcp.md) |
| Tool schemas in prompt | Not documented: "Grok Build automatically uses MCP tools listed under `Available Tools` when relevant." No tool-count limit appears in the primary pages. | [Agents Window MCP](https://docs.grok.com/build/agents-window/mcp.md) |
| Config snippet | `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global). Both are merged; on a name clash the project entry wins. The Terminal UI also reads `.cursor/mcp.json`. | [configuration locations](https://docs.grok.com/build/agents-window/mcp.md), [MCP help](https://docs.grok.com/build/agents-window/help/customization/mcp.md) |

```json
{
  "mcpServers": {
    "server-name": {
      "command": "npx",
      "args": ["-y", "mcp-server"],
      "env": {
        "API_KEY": "value"
      }
    }
  }
}
```

### 3.4 Codex CLI (docs S4, source S5)

Source paths below are under `codex-rs/` at
[`12bf890`](https://github.com/openai/codex/tree/12bf8906b756512aac0102d76b2048c5b9a06dec).

| Topic | Finding | Source |
|---|---|---|
| Output limit and truncation | The model-facing result is cut by a token budget: the per-tool `tools.<tool>.output_token_limit`, else the model's `truncation_policy`. The docs: "Positive token budget for one tool's output, before the standard 20% serialization allowance. Overrides the model's default output truncation budget for that tool." All 13 entries in the bundled `models.json` that matched my search use `"mode": "tokens", "limit": 10000`; 14 `slug` entries exist and I did not check the 14th. Over-budget text is cut in the middle with a header `Warning: truncated output (original token count: N)` and `Total output lines: N`. Text items beyond the budget become `[omitted N text items ...]`. A separate cap (`DEFAULT_OUTPUT_BYTES_CAP`, 1 MiB) sizes the UI event, not the model input. | docs S4 (`tools.<tool>.output_token_limit`); [`core/src/tools/handlers/mcp.rs` L345-348](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/core/src/tools/handlers/mcp.rs#L345-L348); [`core/src/tools/context.rs` L264-290](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/core/src/tools/context.rs#L264-L290); [`utils/output-truncation/src/lib.rs` L70](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/utils/output-truncation/src/lib.rs#L70); [`models-manager/models.json`](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/models-manager/models.json); [`utils/pty/src/lib.rs` L25](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/utils/pty/src/lib.rs#L25) |
| `structuredContent` vs `content` | `structuredContent` wins. In `as_function_call_output_payload`, if `structured_content` is non-null the payload is its JSON text and `content` is not sent; otherwise `content` items are sent. Encrypted-content items short-circuit to `content`. The model sees the text prefixed with `Wall time: N seconds` and `Output:`. `outputSchema`: no model-side handling found. | [`protocol/src/models.rs` L2501-2535](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/protocol/src/models.rs#L2501-L2535); [`core/src/tools/context.rs` L264-285](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/core/src/tools/context.rs#L264-L285) |
| Progress and timeouts | Progress notifications are only logged: `on_progress` calls `info!(...)`. Tool-call timeouts run through `active_time_timeout`, which pauses only while an elicitation is pending. So progress does not reset the timeout. Whether the `rmcp` SDK does anything with progress internally is not confirmed. The configured server timeout caps a per-call requested timeout (`server_timeout.min(requested_timeout)`). | [`rmcp-client/src/logging_client_handler.rs` L63-71](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/rmcp-client/src/logging_client_handler.rs#L63-L71); [`rmcp-client/src/rmcp_client.rs` L312](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/rmcp-client/src/rmcp_client.rs#L312); [`codex-mcp/src/connection_manager.rs` L1629](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/codex-mcp/src/connection_manager.rs#L1629) |
| Default timeouts and keys | Keys `startup_timeout_sec` and `tool_timeout_sec` (seconds, per `[mcp_servers.<name>]`). Docs: startup "Default: 10", tool "Default: 60". Code: `DEFAULT_STARTUP_TIMEOUT = 30 s`, `DEFAULT_TOOL_TIMEOUT = 300 s`, applied with `unwrap_or` when the config key is unset. Docs and code disagree; see §4.4. Optional servers get `mcp_optional_startup_grace_ms` (default 1000) while the initial tool catalog is built. | docs S4 ("Other configuration options"); [`codex-mcp/src/rmcp_client.rs` L127-128](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/codex-mcp/src/rmcp_client.rs#L127-L128); [`codex-mcp/src/connection_manager.rs` L609-616](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/codex-mcp/src/connection_manager.rs#L609-L616) |
| Launch | Fields `command`, `args`, `env`, `env_vars`, `cwd`. The child's environment is built from an allowlist (Unix: `HOME, LOGNAME, PATH, SHELL, USER, __CF_USER_TEXT_ENCODING, LANG, LC_ALL, TERM, TMPDIR, TZ`), plus names listed in `env_vars` that are set locally, plus custom-CA variables, plus the explicit `env` table. `cwd` is the configured value or a fallback directory. Process group: new group; on Unix the child gets only stdio descriptors. Whether the spawn backend clears the rest of the parent environment is not confirmed. | docs S4 ("STDIO servers"); [`rmcp-client/src/utils.rs` L16-45, L163-176](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/rmcp-client/src/utils.rs#L16-L45); [`rmcp-client/src/stdio_server_launcher.rs` L466-474](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/rmcp-client/src/stdio_server_launcher.rs#L466-L474) |
| Restart | The docs show a Restart button in the desktop app and IDE extension. Automatic relaunch of a crashed stdio server is not confirmed: `call_tool` returns `MCP server '<key>' is not connected` when the client is closed and waiting is off. By default an optional stdio server with a cached tool list starts on first use (`features.mcp_lazy_stdio_startup`, default on); set it to `false` to start with the thread. | docs S4; [`codex-mcp/src/connection_manager.rs`](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/codex-mcp/src/connection_manager.rs) |
| Tool schemas in prompt | "MCP tools are always deferred when tool_search is available" (comment on the removed `ToolSearchAlwaysDeferMcpTools` flag); when tool search is not enabled the exposure is `Direct`. When schemas are sent, each ordinary tool's input schema is compacted past `tool_input_schema_max_bytes` (default 5,000 bytes). Filters: `enabled_tools`, `disabled_tools`. No tool-count cap found. When tool search is enabled was not traced. | [`features/src/lib.rs` L342](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/features/src/lib.rs#L342); [`core/src/mcp_tool_exposure.rs` L155-162](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/core/src/mcp_tool_exposure.rs#L155-L162); [`config/src/mcp_types.rs` L261](https://github.com/openai/codex/blob/12bf8906b756512aac0102d76b2048c5b9a06dec/codex-rs/config/src/mcp_types.rs#L261) |
| Config snippet | `~/.codex/config.toml`, or `.codex/config.toml` in a trusted project. CLI form below. | docs S4 ("Connect Codex to an MCP server", "config.toml examples") |

```sh
codex mcp add <server-name> --env VAR1=VALUE1 --env VAR2=VALUE2 -- <stdio server command>
codex mcp add context7 -- npx -y @upstash/context7-mcp
```

```toml
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env_vars = ["LOCAL_TOKEN"]

[mcp_servers.context7.env]
MY_ENV_VAR = "MY_ENV_VALUE"
```

### 3.5 omp (docs and source, S6)

Paths below are under `packages/coding-agent/` at
[`9ef6e82`](https://github.com/can1357/oh-my-pi/tree/9ef6e82520aa3cc5a7265a1be076e43a1232956b); the config
doc is [`docs/mcp-config.md`](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/docs/mcp-config.md).

| Topic | Finding | Source |
|---|---|---|
| Output limit and truncation | No MCP-specific limit found. The comment on `formatStructuredContent` says the payload is "Subject to the usual spill/byte-cap machinery like any other text block." The generic inline budget is `DEFAULT_MAX_LINES = 3000` and `DEFAULT_MAX_BYTES = 50 * 1024`. That these apply to MCP tool results was not traced. | [`src/mcp/tool-bridge.ts` L334-340](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/tool-bridge.ts#L334-L340); [`src/tools/streaming-output.ts` L13-16](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/tools/streaming-output.ts#L13-L16) |
| `structuredContent` vs `content` | Both. `content` blocks are formatted first. A record-shaped `structuredContent` is stored in `details.structuredContent`, and unless the same value already appears in the text blocks it is also appended as a fenced JSON text block, so it reaches the model. `outputSchema` appears in `mcp/types.ts` only as a type field; no other use found in `src/mcp/tool-bridge.ts`. | [`src/mcp/tool-bridge.ts` L435-440](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/tool-bridge.ts#L435-L440); [`src/mcp/types.ts` L255](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/types.ts#L255) |
| Progress and timeouts | Progress restarts the deadline, up to a ceiling. `link.ts`: "Progress restarts the deadline, never past the request's hard cap." With no configured timeout a `tools/call` gets 600 s (`DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS`) and progress can extend it to 3,600 s (`DEFAULT_MCP_TOOL_CALL_MAX_TOTAL_MS`). With a configured timeout (`OMP_MCP_TIMEOUT_MS` or the server's `timeout`) `maxTotalMs` equals `timeoutMs`, so the configured value is a hard cap that progress cannot extend. Other methods get 30 s (`DEFAULT_MCP_TIMEOUT_MS`). | [`src/mcp/timeout.ts` L3-8, L55-78](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/timeout.ts#L55-L78); [`src/mcp/link.ts` L48-51, L768](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/link.ts#L768) |
| Default timeouts and keys | Per-server `timeout` in milliseconds ("`0` disables client-side MCP timeouts"). `OMP_MCP_TIMEOUT_MS` overrides every per-server value; `OMP_MCP_STARTUP_TIMEOUT_MS` also exists. Setting `mcp.startupTimeoutMs` (default 250) is how long initial tool discovery waits, not a server start deadline. A stdio server that does not start within the resolved timeout fails with `did not start within <n> ms`. | [`docs/mcp-config.md` L102, L111](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/docs/mcp-config.md); [`src/mcp/settings.ts` L43-53](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/settings.ts#L43-L53); [`src/mcp/host/endpoint.ts` L1121](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/host/endpoint.ts#L1121) |
| Launch | Stdio fields: `command` (required), `type`, `args`, `env`, `cwd`. `cwd` resolves as `path.resolve(cwd ?? getProjectDir(), config.cwd ?? "")`. The spawn env is the parent environment with the configured `env` overlaid (`workerEnvFromParent`). Stdio `env` values starting with `!` run as a shell command with a 10 s timeout. By default (`mcp.shared`, true) servers run through a daemon so every omp instance shares one process per server and a cached tool catalog; servers that hold a session keep one process per instance. | [`src/mcp/client.ts` L90-92](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/client.ts#L90-L92); [`src/subprocess/worker-client.ts` L233-241](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/subprocess/worker-client.ts#L233-L241); [`src/mcp/settings.ts` L56-67](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/settings.ts#L56-L67); [`docs/mcp-config.md` L149-165, L430-432](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/docs/mcp-config.md) |
| Restart | Crash guard: `CRASH_LIMIT = 5` failed starts or unexpected exits within `CRASH_WINDOW_MS = 30_000` makes the host refuse to start that server for `CRASH_REFUSAL_MS = 30_000`. Otherwise the next request starts a fresh process. A shared server stops after `mcp.idleStopMinutes` (default 5) idle and "restarts on the next request". Manual: `/mcp reconnect <name>`, `/mcp reload`. | [`src/mcp/host/endpoint.ts` L79-83, L1105](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/host/endpoint.ts#L79-L83); [`src/mcp/link.ts` L247](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/link.ts#L247); [`src/mcp/settings.ts` L69-79](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/settings.ts#L69-L79) |
| Tool schemas in prompt | Every MCP tool is a top-level tool by default. `mcp.evalNamespaces` (default `false`) switches to one eval global per server. Tool names are `mcp__<server>_<tool>` capped at 64 characters. BM25 tool discovery is gone: `settings.ts` deletes `tools.discoveryMode`, `mcp.discoveryMode` and `mcp.discoveryDefaultServers` with "no replacement". | [`src/mcp/settings.ts` L81-92](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/settings.ts#L81-L92); [`src/mcp/tool-bridge.ts` L680](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/mcp/tool-bridge.ts#L680); [`src/config/settings.ts` L3816-3830](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/packages/coding-agent/src/config/settings.ts#L3816-L3830) |
| Config snippet | Project `.omp/mcp.json`, user `~/.omp/agent/mcp.json`. omp also reads root `mcp.json` and `.mcp.json`, and translates project-level `<cwd>/.claude/.mcp.json`, `<cwd>/.claude/mcp.json`, `<cwd>/.codex/config.toml` and `opencode.json`. "Other tools' home-directory configs are never read", so `~/.cursor/mcp.json` and `~/.claude.json` are not. | [`docs/mcp-config.md` L19-40](https://github.com/can1357/oh-my-pi/blob/9ef6e82520aa3cc5a7265a1be076e43a1232956b/docs/mcp-config.md) |

```json
{
	"$schema": "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json",
	"mcpServers": {
		"filesystem": {
			"command": "npx",
			"args": ["-y", "@modelcontextprotocol/server-filesystem", "/absolute/path/one", "/absolute/path/two"]
		}
	}
}
```

### 3.6 pi, for comparison (docs and source, S7)

Paths are under [`10724db`](https://github.com/earendil-works/pi/tree/10724db88fff5a336949d1d6619005a3b5bf7f0f);
the config doc is
[`packages/coding-agent/docs/mcp.md`](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/coding-agent/docs/mcp.md).

| Topic | Finding | Source |
|---|---|---|
| Output limit and truncation | `MCP_OUTPUT_MAX_BYTES = 20 * 1024`. Longer model-facing text is cut in the middle with a `…N chars truncated…` marker and a `Warning: truncated output (original token count: N)` header; the full text is saved to a temp file whose path is in the result. Codemode scripts receive the whole result. | [`packages/mcp/src/output-limit.ts` L9, L43-60](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/mcp/src/output-limit.ts#L9); `mcp.md` ("Text results over 20 KB reach the model with their middle removed") |
| `structuredContent` vs `content` | `content` when non-empty; `structuredContent` (as JSON) only when `content` is empty. | [`packages/mcp/src/model-content.ts` L26](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/mcp/src/model-content.ts#L26); [`packages/mcp/src/protocol/content.ts` L112-118](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/mcp/src/protocol/content.ts#L112-L118) |
| Progress and timeouts | Progress re-arms the full timeout (`handleProgress` calls `armTimeout`), with no total cap in `client.ts`. `mcp.md`: "`timeout`: per-request timeout in seconds (default 60). Progress notifications reset it." | [`packages/mcp/src/client.ts` L890-895, L915](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/mcp/src/client.ts#L890-L895); `mcp.md` L70 |
| Default timeouts and keys | Per-server `timeout` in seconds, default 60 (`DEFAULT_TIMEOUT_SECONDS`). The client's own fallback is 30 s when no value is passed. After a rejected `initialize` a stdio server is started once more with protocol `2026-07-28` and a 10 s connect timeout. | [`packages/coding-agent/src/extensions/mcp/runtime.ts` L54, L68, L228](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/coding-agent/src/extensions/mcp/runtime.ts#L54); [`packages/mcp/src/client.ts` L57](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/mcp/src/client.ts#L57) |
| Launch | `command`, `args`, `env`, `cwd` (relative `cwd` resolves against the session directory). Env is `{ ...process.env, ...config.env }` unless `inheritEnv === false`, which pi does not set. Stop: close stdin, `SIGTERM`, then `SIGKILL` to the process group. | [`packages/mcp/src/transports/stdio.ts` L100](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/mcp/src/transports/stdio.ts#L100); `mcp.md` L64, L105 |
| Restart | No automatic restart. "A dropped connection is shown as disconnected and reconnects on the next call." | `mcp.md` L103; [`runtime.ts`](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/coding-agent/src/extensions/mcp/runtime.ts) |
| Tool schemas in prompt | Per-server `exposure`: `codemode` (default, "Callable from `codemode` scripts, but not declared to the model"), `deferred` (loaded by `tool_search`), `direct` (declared like a built-in tool), `hidden`. Codemode declarations are listed only within `codemode.inlineBudget` (estimated tokens, default 0). | `mcp.md` L220-229; [`docs/codemode.md`](https://github.com/earendil-works/pi/blob/10724db88fff5a336949d1d6619005a3b5bf7f0f/packages/coding-agent/docs/codemode.md) |
| Config snippet | User `~/.pi/agent/mcp.json`, project `.pi/mcp.json` (read after project trust). Pi reads no other client's file. | `mcp.md` L8-34 |

```sh
pi mcp add filesystem -- npx -y @modelcontextprotocol/server-filesystem .
```

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    }
  }
}
```

The JSON is the file the `pi mcp add` command produces; the docs show the command and the file format
separately.

## 4. Discrepancies and surprises in the sources

### 4.1 What reaches the model when a result has both fields

The three clients that document it disagree. Codex sends only `structuredContent` JSON when it is non-null.
Pi sends `content` and falls back to `structuredContent` only when `content` is empty. omp sends `content`
and appends `structuredContent` as a fenced JSON block unless the same value is already in the text. Claude
Code, Kiro and Cursor do not document it.

### 4.2 Progress notifications

Four different behaviors. Pi resets the whole timeout on every progress notification with no ceiling. omp
resets it but caps the call at 3,600 s when no timeout is configured, and at the configured value when one is.
Claude Code does not extend its wall-clock timeout on progress but does count progress as activity for its
idle timer. Codex only logs progress. Kiro and Cursor do not document progress.

### 4.3 Cursor's documentation URLs

All three Cursor MCP documentation URLs return 308 redirects to `docs.grok.com`. The destination pages are
titled for "Grok Build" and its "Agents Window" and "Terminal UI". They still use Cursor paths
(`~/.cursor/mcp.json`, `.cursor/mcp.json`) and Cursor links. The `startup_timeout_sec`/`tool_timeout_sec`
defaults on the Terminal UI page belong to that tool's `~/.grok/config.toml`, not to `mcp.json`. The
relationship to the Cursor editor is not stated on any page I fetched.

### 4.4 Codex docs and code disagree on timeout defaults

The docs say `startup_timeout_sec` "Default: 10" and `tool_timeout_sec` "Default: 60". In
`codex-mcp/src/rmcp_client.rs` L127-128 the constants are `DEFAULT_STARTUP_TIMEOUT = 30 s` and
`DEFAULT_TOOL_TIMEOUT = 300 s`, and `connection_manager.rs` L609-616 uses them when the config key is unset.
I did not run Codex to see which value takes effect. Another place, the built-in `codex_apps` server, sets
its own `startup_timeout_sec` to 30 s.

### 4.5 Claude Code's two limits on text output

A text result over 50,000 characters is written to a file even when it is under 25,000 tokens. Setting
`MAX_MCP_OUTPUT_TOKENS` does not move the 50,000-character rule. A tool raises it by setting
`_meta["anthropic/maxResultSizeChars"]` (ceiling 500,000), which then also overrides
`MAX_MCP_OUTPUT_TOKENS` for text content.

## 5. Config file locations side by side

| Client | Project | User | Top-level key | Stdio `type` required | Also reads |
|---|---|---|---|---|---|
| Claude Code | `.mcp.json` | `~/.claude.json` | `mcpServers` | docs show `"type": "stdio"` | n/a |
| Kiro | `.kiro/settings/mcp.json` | `~/.kiro/settings/mcp.json` | `mcpServers` | no | agent config `mcpServers` |
| Cursor | `.cursor/mcp.json` | `~/.cursor/mcp.json` | `mcpServers` | listed as required in the STDIO field table, omitted in the snippets | n/a |
| Codex | `.codex/config.toml` (trusted projects) | `~/.codex/config.toml` | `[mcp_servers.<name>]` (TOML) | no | n/a |
| omp | `.omp/mcp.json` | `~/.omp/agent/mcp.json` | `mcpServers` | optional; inferred from `command` | root `mcp.json`, `.mcp.json`, `.claude/.mcp.json`, `.claude/mcp.json`, `.codex/config.toml`, `opencode.json` |
| pi | `.pi/mcp.json` | `~/.pi/agent/mcp.json` | `mcpServers` | no | nothing |

Sources: §3.1 to §3.6 rows "Config snippet".

## 6. What a stdio server can rely on, by client

Observations only; nothing here is a recommendation.

- Parent environment: pi and omp pass the parent environment through with the configured `env` on top. Codex
  builds the child environment from an allowlist plus names listed in `env_vars`. Claude Code, Kiro and
  Cursor do not document it.
- Working directory: pi, omp and Codex have a `cwd` key. Claude Code instead sets `CLAUDE_PROJECT_DIR` in the
  server's environment. Kiro and Cursor do not document it.
- Concurrent processes: omp's default `mcp.shared` runs one process per server shared across omp instances;
  the other clients document one process per session or do not say.
- Result size the client forwards unchanged: pi 20 KiB; Claude Code 25,000 tokens (50,000 characters of text
  unless the tool raises it); Codex about 10,000 tokens plus a 20% allowance with the bundled model budgets.
  omp, Kiro and Cursor: no confirmed number.

## 7. Dates and versions

| Source | Date or version seen |
|---|---|
| Claude Code docs | no date on pages; changelog newest entry read was 2.1.340; features cited need v2.1.203 (idle floor), v2.1.280 (description length), v2.1.284 (`/mcp reconnect all`) |
| Kiro docs | MCP overview "Page updated: November 27, 2026"; other pages undated; CLI features cited need 2.31 (V3 tool search), 3.4.0 (`timeoutMs` in V3) |
| Cursor (docs.grok.com) | undated |
| Codex | docs undated; source `12bf8906b756512aac0102d76b2048c5b9a06dec`, committed 2026-12-09T03:55:49Z |
| omp | `9ef6e82520aa3cc5a7265a1be076e43a1232956b`, committed 2026-12-09T04:13:23+01:00 |
| pi | `10724db88fff5a336949d1d6619005a3b5bf7f0f`, committed 2026-12-08T17:45:15-08:00 |

## 8. What could not be verified

Claude Code
- `structuredContent` and `outputSchema` handling. Searched the MCP and env-var pages (no hits for either
  term) and the changelog for `structured` (only unrelated structured-output flags). I did not read the MCP
  page or changelog end to end.
- Working directory and parent-environment inheritance of a spawned stdio server.
- Whether the stdio idle timer (30 minutes) is reset by anything other than progress notifications and
  responses.
- Path of local-scope storage (I read user and project scope).

Kiro
- Any output size limit or truncation of tool results (searched the MCP, configuration, usage, settings and
  built-in tools pages).
- `structuredContent` and `outputSchema` handling.
- Whether progress notifications reset `requestTimeout`.
- Any IDE timeout setting; the timeout keys are documented for the CLI only.
- How `mcp.initTimeout` (5000 ms) interacts with the per-server `timeout` (60000 ms).
- Working directory, environment inheritance, and what happens when a stdio server crashes.
- The IDE Tool Search threshold and any V3 threshold.

Cursor
- Whether the `docs.grok.com` pages describe the Cursor editor's MCP client, a separate product, or both.
- Output limits, `structuredContent` handling, progress handling, MCP timeouts for the `mcp.json` path,
  `cwd`, environment inheritance, crash restart, and whether tool schemas are loaded up front or deferred.
- A tool-count limit. A figure of "40 tools" appears in forum posts on `forum.cursor.com`, which are not a
  primary source; none of the fetched primary pages states a limit.

Codex
- Which timeout default takes effect, docs (10 s / 60 s) or code (30 s / 300 s) (§4.4).
- The model default `truncation_policy` for models outside the bundled list, and the 14th `slug` entry in
  `models.json`.
- Whether the `rmcp` SDK (external dependency) handles progress notifications beyond what Codex logs.
- Whether the spawn backend clears the parent environment before applying the allowlisted `envs`.
- Automatic relaunch of a crashed stdio server.
- The condition that turns tool search on (and so defers MCP tools).
- `outputSchema` handling in model-facing output.
- The `developers.openai.com/codex/config-reference` page, linked from `docs/config.md`, was not fetched.

omp
- A numeric output cap for MCP tool results and whether the generic 50 KiB / 3,000-line budget applies to
  them.
- `outputSchema` use. Only the type field in `mcp/types.ts` was found.
- Whether `host/` enforces timeouts for upstream work, beyond the client-side deadline in `link.ts`.
- Package version; I did not read `package.json`.

pi
- Whether the default exposure `codemode` is enforced in code. I read it from `mcp.md`, not from
  `packages/coding-agent/src/core/mcp-servers.ts`.
- Whether results are validated against the declared `outputSchema`.
- Which commit first put the MCP files on `main`, and package versions.

All clients
- Behavior I did not run. No client was started; every statement is from docs or source text.
- Only Claude Code, Kiro, Codex, omp and pi were read at the versions in §7. Behavior in other releases may
  differ.

## 9. Reproducing

Scratch directory `/tmp/mcp-research` (not committed). In outline:

```sh
git clone --depth 1 https://github.com/openai/codex.git
git clone --depth 1 https://github.com/can1357/oh-my-pi.git
git clone --depth 1 https://github.com/earendil-works/pi.git
curl -sL https://code.claude.com/docs/en/mcp.md -o cc-mcp.md
curl -sL https://code.claude.com/docs/en/env-vars.md -o cc-env.md
for p in mcp mcp/configuration mcp/usage mcp/tool-search custom-agents/configuration-reference reference/settings; do
  curl -sL "https://kiro.dev/docs/$p.md" -o "kiro-$(basename $p).md"; done
curl -sIL https://cursor.com/docs/context/mcp   # 308 -> docs.grok.com
curl -sL https://docs.grok.com/build/agents-window/mcp.md -o grok-mcp.md
curl -sL https://docs.grok.com/build/features/mcp-servers.md -o grok-ts.md
curl -sL 'https://learn.chatgpt.com/docs/extend/mcp?surface=cli' -o codex-mcp.html
# then rg for the phrases and symbols quoted above
```
