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
- Partial failure keeps the successful papers in `structuredContent`. `isError: true` is reserved
  for results that would mislead: no provider succeeded, or fewer than half succeeded with fewer
  than three papers. A milder failure is a warning line in `content` plus `errors[]` in the
  payload. Only a total failure throws, because a throw discards the payload. (Threshold refined
  by [Kebijakan fan-out](https://github.com/amaldevice/pi-research-tools/issues/4).)
- Truncation is always explicit (`truncated: true`), because a fan-out that quietly loses providers
  is indistinguishable from "no papers exist on this topic".
