# The MCP server is hand-rolled, stdio-only, and speaks both protocol eras

`pi-research mcp` is a subcommand of the existing CLI bundle. It answers JSON-RPC on stdio with about 250 lines of its own code and no runtime dependency on an MCP SDK. It speaks the legacy `initialize` handshake (Codex and Cursor default to it) and the modern `server/discover` revision (Claude Code and omp), advertises only the `tools` capability, and sits behind one small interface that takes a message and returns responses. The reason is memory: idle RSS was 44.8 MiB hand-rolled against 72.4 MiB with SDK v2, which also adds `zod` and `@opentelemetry/api` and a 15 MiB install to a package that has neither.

## Considered Options

- **Official SDK v2 at runtime**: rejected. It serves both eras from one factory with less code, but costs 28 MiB of idle memory per resident process and two new dependencies.
- **Official SDK v1**: rejected. It serves the legacy era only, so a modern-only client would fail the other way round.
- **An HTTP or SSE transport, or a daemon**: rejected. A resident daemon is the CPU and RAM cost this server exists to avoid. The client starts the process and stdin close ends it.
- **A second bundle for the server**: deferred. The server is a dynamic import inside the existing bundle. If the real idle RSS misses the target, split to a separate bundle. That is a build-script change only.

## Consequences

- Targets: idle RSS at most 64 MiB before first use, at most 180 MiB after one page fetch and one `deep_research` (raised from 160 MiB in #119: the real bundle measured 169–170 MiB on Node 24 after the #112/#113 `deep_research` work landed), first `tools/list` within 150 ms, idle CPU at most 0.5% over 60 seconds. A test fails if the CLI bundle statically imports `defuddle`, `linkedom`, `turndown` or `unpdf`, a CI smoke test asserts idle RSS at most 96 MiB, and the release checklist runs the full measurement. The numbers come from a Node 24 measurement. If the real bundle misses one, change the target in the docs before the test.
- The page cache purges on access and insert, never on a timer, so an idle server has no wake-ups.
- The official SDK is an exact-pinned `devDependency` only. Contract tests drive the spawned server with the v1 client (legacy era) and the v2 client (modern era), so drift in the protocol shows up before a release.
- A hand-rolled loop must keep up with the protocol. The roadmap plans a redesign of the `tools/call` result and tasks for long calls. If supporting them needs more than about 100 extra lines, swap in SDK v2 behind the same interface and accept its memory cost.
- At most two `tools/call` run at once, the rest queue, and a single input line over 1 MiB is rejected. The process exits on stdin close, SIGTERM and SIGINT.
- Not implemented: `subscriptions/listen`, `input_required`, tasks, resources, prompts, logging, sampling, batching.
