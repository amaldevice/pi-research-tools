# Browser strategy: isolated, opt-in, with one accepted gap

`fetch_page` with `browser: true` renders JavaScript pages through a user-installed `agent-browser`.
Recorded in the closed ticket
[Browser escalation policy](https://github.com/amaldevice/pi-research-tools/issues/58).

## Decision

- Explicit only. No automatic escalation; a thin or blocked page suggests retrying with
  `browser: true` when the binary is available. A missing or older-than-0.45.0 binary is an
  `unavailable` error, never a silent fallback to plain HTTP.
- The browser is agent-browser's own headless Chrome with a fresh temporary profile and no logins.
  Attaching to a user-run Chrome, `--auto-connect`, `--profile`, and `--state` are out of scope.
- The URL is validated before launch and the final URL re-checked after navigation. If it landed on
  a blocked address, the content is discarded and the call returns `blocked`.
- Text comes from agent-browser's `read` output. Each call uses its own session, always closed, with
  a one-minute idle timeout for leaked daemons and a 45-second wall clock.

## The accepted gap

Chrome resolves addresses and follows redirects and subresources itself, so the connect-time address
guard from the HTTP path does not apply, and DNS rebinding is possible. Requests Chrome makes during
navigation are unguarded, although their content is not returned.

## Considered Options

- **`--allowed-domains` set to the page's host**: rejected. It blocks the CDN scripts most
  JavaScript pages load, and agent-browser rejects it together with `--cdp` and `--auto-connect`.
- **Attach to a dedicated-profile Chrome the user runs**: deferred. It would allow logged-in pages,
  and the agent would inherit every login in that profile.
- **`--auto-connect` to the user's own Chrome**: rejected. It reads the real profile, needs a click
  on Chrome 144+, and blocks for up to 20 seconds.
- **Automatic escalation on thin pages**: rejected. A launch costs 4 to 10 seconds and should not
  start by surprise.
- **Our own CDP client**: rejected. It would own endpoint discovery, target handling, and protocol
  drift.

## Consequences

- The residual risk is bounded by opt-in per call and by the isolated profile having no logins.
- agent-browser exits 1 for every failure, so errors are classified by message text and the wrapper
  needs a recorded-output test double.
- Installing agent-browser and Chrome for Testing is the user's step, documented in the README.
