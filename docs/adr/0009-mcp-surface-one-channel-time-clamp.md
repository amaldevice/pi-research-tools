# The MCP surface is five core tools, one result channel, and a 55-second clamp

`pi-research mcp` exposes `search_web`, `fetch_page`, `deep_research`, `academic_search` and `paper_detail` by default. It returns each result as the Rendering in `content` and sends no `structuredContent` and no `outputSchema`. It clamps every call's wall clock to `PI_RESEARCH_MCP_MAX_SECONDS` (default 55). The reason is context: the research on client behaviour found that Codex shows only `structuredContent`, pi shows `content` first, and omp shows `content` plus `structuredContent` as a JSON block, so sending both would put the same Digest in context twice on omp. The TS SDK client's 60-second default timeout is not reset by progress, and Codex's docs say 60 seconds, so a 60-second `standard` call sits on the edge.

## Considered Options

- **Both `content` and `structuredContent`**: rejected. omp would show the Digest twice, and the Payload is for pi codemode and CLI `--json`, which keep it.
- **All nine tools declared**: rejected. The set costs about 1,500 tokens of input schema, the `outputSchema` declarations another 2,600, and `download_paper` writes files. `--tools` widens the set on request.
- **A code-execution sandbox in the server (Code Mode)**: rejected. It adds RAM and a dependency, and pi already has codemode.
- **Documenting 60 and 120 seconds and letting short-timeout clients fail**: rejected. A client that abandons a call at 60 seconds has already spent the work.

## Consequences

- `deep` and `standard` differ only in work counts (Sub-queries, pages) until a user raises `PI_RESEARCH_MCP_MAX_SECONDS` to 120 or more. The `deep_research` description says the server caps time to fit client timeouts.
- ADR 0007's rule that each channel carries the whole Digest still holds, because the Rendering alone does. The MCP surface simply does not send the second copy.
- On the MCP surface `fetch_page` has no `browser` parameter, since launching a Chrome costs hundreds of MB and breaks the idle-memory target. Its `maxChars` defaults to 12,000 and caps at 30,000. No MCP result exceeds 32,000 characters, under Codex's budget of about 10,000 tokens.
- Descriptions are MCP-specific and at most 300 characters. A test keeps the `tools/list` of the core set under about 4,000 characters.
- Annotations on the core five are read-only, non-destructive, idempotent and open-world. `download_paper` is not read-only.
- Progress notifications go out only when the request carries a progress token, one per phase. `notifications/cancelled` aborts the call. A tool failure is a normal result with `isError`. An invalid argument or unknown tool is a JSON-RPC `-32602`.
