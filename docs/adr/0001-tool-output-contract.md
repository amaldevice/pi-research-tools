# Tool output contract: rendering, payload, and partial failure

Every research tool declares an `outputSchema` and returns a matching `structuredContent`, because
a codemode script receives a tool's text content as one string when no schema is declared — which
would force every script to regex-parse markdown. The model keeps reading `content`; scripts read
`structuredContent`. The two channels are deliberately not the same size: the rendering shows ten
compact results, the payload carries every field the markdown omits.

## Considered Options

- **Text only** (the previous shape): scripts get one markdown string. Rejected — filtering results
  requires parsing prose, and the parse breaks whenever the rendering changes.
- **`details` only**: `details` is the TUI rendering channel, not a script channel. Rejected — it
  never reaches a codemode script.
- **Per-tool schemas**: rejected — any script combining two tools would need an adapter per pair.

## Consequences

- `download_paper` is exempt: it returns a filesystem path, not data.
- Partial failure returns `isError: true` with the successful papers still in `structuredContent`.
  Only a total failure throws, because a throw discards the payload.
- Truncation is always explicit (`truncated: true`), because a fan-out that quietly loses providers
  is indistinguishable from "no papers exist on this topic".
