# agent-browser as a fetch strategy

Ticket: [amaldevice/pi-research-tools#54](https://github.com/amaldevice/pi-research-tools/issues/54) ("Research: agent-browser as a fetch strategy"), child of #49, blocks #58.

Question: how does the `agent-browser` CLI fetch the rendered text or markdown of one URL, non-interactively?
Scope: commands and flags, JSON output, `--cdp` / `--auto-connect`, exit codes, timeouts, daemon lifecycle,
install and version detection, security.

Primary sources only: the vendor docs and the shipped CLI. Live observations are marked **[live]** and carry
the exact command. All live runs were made on 2026-12-09 (UTC), macOS 27.2 arm64, `agent-browser 0.45.0`
(the current `latest` on npm, `npm view agent-browser dist-tags`), Chrome for Testing 159.0.8154.59, headless,
in a scratch setup (see [Method](#method)).

## Source index

| ID | Source |
|---|---|
| S1 | vercel-labs/agent-browser README (shipped in the npm package, 0.45.0) — https://github.com/vercel-labs/agent-browser |
| S2 | Commands — https://agent-browser.dev/commands (Markdown: https://agent-browser.dev/commands.md) |
| S3 | CDP Mode — https://agent-browser.dev/cdp-mode |
| S4 | Security — https://agent-browser.dev/security |
| S5 | Configuration — https://agent-browser.dev/configuration |
| S6 | Installation — https://agent-browser.dev/installation |
| S7 | Sessions — https://agent-browser.dev/sessions |
| S8 | `agent-browser --help` output, 0.45.0 **[live]** |
| S9 | `agent-browser skills get core --ref commands`, 0.45.0 (version-matched command reference shipped in the CLI) **[live]** |
| S10 | Index of all doc pages — https://agent-browser.dev/llms.txt |

## TL;DR

| Need | Answer |
|---|---|
| One-call fetch, no browser, no JS | `agent-browser read <url> --json`. Plain HTTP. Sends `Accept: text/markdown`, falls back to `<url>.md`, then to text extracted from HTML. S2 |
| Rendered DOM (JS executed) as text | `open <url>`, then `read` with no URL (or `get text body`). Needs a daemon and a Chrome. S2, live-verified |
| Rendered DOM in one process call | `agent-browser batch --json --bail "open <url>" "wait --load networkidle" "read"` **[live]** |
| JSON shape | Envelope `{"success","data","error"}`. `read` puts the text in `data.content`. Section [JSON output](#json-output) |
| Failure signal | Exit code `1` for every failure observed. Reason is in `error` (JSON) or on stderr (plain). `0` on success. Nothing other than `1` observed from the CLI |
| Timeouts | `read --timeout <ms>` works. `open` has no `--timeout`. `AGENT_BROWSER_DEFAULT_TIMEOUT` defaults to 25000 and must stay under the 30 s IPC limit. A navigation to a server that never answers ended at 30 s with `outcome_unknown` |
| Daemon | Starts on the first command, **stays running** after the call (idle shutdown default 1 h). `read <url>` starts a daemon but no Chrome; `open` starts both. `close` stops daemon and Chrome. `close --all` stops every session |
| Installed? Version? | `agent-browser --version` or `-V` prints `agent-browser 0.45.0`, exit 0. `--json` does not change it. `command -v agent-browser` exit 1 when missing |
| Attach to a running Chrome | `--cdp <port\|url>` verified against a scratch Chrome. `--auto-connect` **not run** on purpose (it reads the user's default Chrome profile dir). Section [Attaching](#attaching-to-a-running-chrome) |
| Main security caveats | No network restrictions by default (loopback and private hosts reachable, `file://` navigable). `--allowed-domains` exists but is rejected with `--cdp` and `--auto-connect`. Page text is untrusted: use `--content-boundaries` |

## Method

Scratch setup, nothing installed globally or in the repo, user's Chrome never launched or attached to:

```sh
npm i --prefix /tmp/ab agent-browser            # -> agent-browser@0.45.0, native binary darwin-arm64
export HOME=/tmp/ab/home                         # state dir ~/.agent-browser lands in scratch
export AGENT_BROWSER_EXECUTABLE_PATH=".../Google Chrome for Testing"   # scratch copy, see below
```

- `agent-browser install` failed twice here (see [What I could not verify](#what-i-could-not-verify)). I
  downloaded the same Chrome for Testing 159.0.8154.59 zip from the URL the installer printed with `curl -C -`
  and unzipped it under `/tmp/ab/cft`, then pointed `AGENT_BROWSER_EXECUTABLE_PATH` at it.
- For `--cdp` I started a second scratch Chrome for Testing myself:
  `--headless=new --remote-debugging-port=9333 --user-data-dir=/tmp/ab/cdp-profile`.
- Local test pages were served by a throwaway `python3` server on `127.0.0.1:18765` (`/js` injects text with
  `setTimeout`; `/slow` sleeps 60 s). All processes were stopped afterwards (`ps` shows 0 agent-browser or
  Chrome for Testing processes).

## Commands to fetch one URL

### `--help` (S8, trimmed to the relevant lines)

```
$ agent-browser --help
agent-browser - fast browser automation CLI for AI agents

Usage: agent-browser <command> [args] [options]

Unknown commands exit with status 1, including when help is requested.
...
Core Commands:
  open <url>                 Navigate to URL
  read [url]                 Fetch agent-readable text
  ...
  snapshot                   Accessibility tree with refs (for AI)
  eval <js>                  Run JavaScript
  connect <port|url>         Connect to browser via CDP
  close [--all]              Close browser (--all closes every session)
Get Info:  agent-browser get <what> [selector]
  text, html, value, attr <name>, title, url, count, box, styles, cdp-url
...
Options:
  --json                     JSON output
  --cdp <port|url>           Connect via CDP or Firefox WebDriver BiDi; ...
  --auto-connect             Connect to a running Chrome to reuse its auth state
  --idle-timeout <time>      Shut down daemon after inactivity: 10s, 3m, 1h, or raw ms
                             (default: 1h; 0 disables; dashboard input resets the timer)
  --content-boundaries       Wrap page output in boundary markers
  --max-output <chars>       Truncate page output to N chars
  --allowed-domains <list>   Restrict network domains and non-HTTP document navigation; ...
  --session <name>           Isolated session ...
```

Per-command help does not exist in 0.45.0 **[live]**:

```
$ agent-browser read --help
Unknown command: read --help
exit 1
```

S1 says "`agent-browser <command> --help` for one command". That sentence is stale for 0.45.0. S2 and S8
both say unknown commands (including help requests) exit 1. Use `--help` (global) or
`agent-browser skills get core --ref commands` (S9) for the command reference.

### Strategy A: `read <url>` (no browser)

S2: "`read` fetches a URL without launching Chrome ... Explicit URL reads send `Accept: text/markdown` by
default, try the same URL with `.md` appended when the first response is not markdown, walk ancestor paths
toward `/` to find the nearest `llms.txt` ... and fall back to readable text extracted from HTML."

Flags (S2, S9): `--raw` (body without HTML extraction), `--require-md` (fail unless `Content-Type:
text/markdown`), `--outline`, `--llms <index|full>`, `--filter <text>`, `--timeout <ms>`. Global
`--allowed-domains`, `--content-boundaries`, `--max-output` also apply.

**[live]** `read` never starts Chrome and does not run JavaScript. `example.com` (HTML only):

```
$ agent-browser read https://example.com
This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.
exit 0

$ agent-browser read https://example.com --require-md
✗ Expected text/markdown, got text/html
exit 1
```

A server that answers `Accept: text/markdown` (agent-browser.dev itself) returns markdown, and `source` says so:

```
$ agent-browser read https://agent-browser.dev/ --json    # data minus content/lifecycle
{'contentType': 'text/markdown; charset=utf-8', 'finalUrl': 'https://agent-browser.dev/',
 'source': 'accept-markdown', 'status': 200, 'truncated': False, 'url': 'https://agent-browser.dev/'}
```

JS-injected content is **not** seen by `read <url>`. Local page whose body is
`<h1>static</h1><div id=a></div>` plus a script that fills `#a` with `rendered-by-js`:

```
$ agent-browser read http://127.0.0.1:18765/js --json
{"success":true,"data":{"content":"# static","contentType":"text/html","finalUrl":"http://127.0.0.1:18765/js",
 "lifecycle":{"effectiveLaunch":{"browserLaunched":false,...},"launched":false,...},
 "source":"html-fallback","status":200,"truncated":false,"url":"http://127.0.0.1:18765/js"},"error":null}
```

The real `https://example.com` shows the same gap. `read` returns one paragraph. The rendered DOM
(`open` + `get text body`) also contains the Arabic, Chinese, French, Russian and Spanish paragraphs and a
"Learn more" link, which a script on the page adds.

### Strategy B: `open <url>` then `read` (rendered DOM)

S2: "Omit the URL to read the rendered DOM of the active tab in the current browser session, including browser
auth state and client-side updates."

```
$ agent-browser open http://127.0.0.1:18765/js >/dev/null
$ agent-browser wait 800
$ agent-browser read --json
{"success":true,"data":{"content":"# static\n\nrendered-by-js","contentType":"text/html",
 "finalUrl":"http://127.0.0.1:18765/js","lifecycle":{...,"launched":false,...},
 "source":"active-tab-html","truncated":false,"url":"http://127.0.0.1:18765/js"},"error":null}
```

`source` is `active-tab-html` here, against `html-fallback` and `accept-markdown` for URL reads. A wrapper can
branch on it. The content is Markdown-ish text (`# static`) extracted from the DOM, not raw HTML.

Alternatives for the same page: `get text body` (plain `innerText`, JSON field `data.text`), `snapshot`
(accessibility tree, `- link "Learn more" [ref=e1]`), `eval <js>`.

One process call, which avoids a daemon race between separate invocations **[live]**:

```
$ agent-browser batch --json --bail "open <url>" "wait --load networkidle" "read"
[{"command":["open","<url>"],"error":null,"result":{...,"title":"JS","url":"..."},"success":true},
 {"command":["wait","--load","networkidle"],...,"success":true},
 {"command":["read"],"result":{"content":"# static\n\nrendered-by-js",...,"source":"active-tab-html"...},"success":true}]
```

Always pass `--bail`. Without it, a failed `open` is followed by `read`, which then reports Chrome's own
error page as a successful read **[live]**:

```
$ agent-browser batch --json "open https://nonexistent.invalid/" "read"
[{"command":["open","https://nonexistent.invalid/"],"error":"Navigation failed: net::ERR_NAME_NOT_RESOLVED","result":null,"success":false},
 {"command":["read"],"result":{"content":"#\nThis site can’t be reached\n\nnonexistent.invalid’s server IP address could not be found. ...",
  "finalUrl":"chrome-error://chromewebdata/","source":"active-tab-html",...},"success":true}]
exit 1
```

The batch exit code is 1 either way. With `--bail` the array stops after the failed `open`. A caller that
runs `open` and `read` as two separate commands must check the `open` exit code before reading, or check that
`finalUrl` does not start with `chrome-error://`.

`wait --load networkidle` ran fine on the local page. S2 warns that `networkidle` may never resolve on pages
with SSE, WebSockets or polling, and that a load-state wait "runs for its whole timeout budget".

## JSON output

`--json` (or `AGENT_BROWSER_JSON`) gives one JSON object on stdout. Every response has the same envelope **[live]**:

```
success path: {"success":true, "data":{...}, "error":null}
failure path: {"success":false,"data":null,   "error":"<message>"}
```

`data` per command, as observed:

| Command | `data` fields |
|---|---|
| `read <url>` | `content`, `contentType`, `finalUrl`, `source` (`accept-markdown`, `html-fallback`, `active-tab-html`), `status` (HTTP status, URL reads only), `truncated`, `url`, `lifecycle` |
| `open <url>` | `targetId`, `title`, `url`, `lifecycle` |
| `get text body` | `origin`, `text`, `lifecycle` |
| `close` | `closed`, `restoreStatus`, `saveStatus`, `lifecycle` |

`lifecycle.launched` says whether this call started a browser. `lifecycle.reused` says it used an existing one.
Failures can carry extra keys: `code` (`outcome_unknown`, `tab_gone`), `warning` (`page_wedged: ...`), `type`
(`invalid_value` for bad flags). Plain mode puts failure text on **stderr** and nothing on stdout. JSON mode
puts it on **stdout** and leaves stderr empty **[live]**. Plain mode also prints `[agent-browser] launched
browser` to stderr on a cold start.

`--version --json` is ignored. It prints the plain line (see [Version detection](#installed-and-version-detection)).

## Exit codes and failures

S2 documents these exit codes: unknown commands exit 1; `doctor` exits 0 when all checks pass and 1 when any
fail; `mcp call` exits 0 on success, 1 when the tool errors, 2 for an unknown tool or invalid arguments. S2 and
S8 document no table of exit codes for `open` or `read`. Observed **[live]**, all `exit 1` unless noted:

| Case | Command | Message (`error`) |
|---|---|---|
| Success | `read https://example.com` | exit 0 |
| DNS failure, `read` | `read https://nonexistent.invalid/ --json` | `Read request failed: error sending request for url (https://nonexistent.invalid/): client error (Connect): dns error: failed to lookup address information: nodename nor servname provided, or not known` |
| Connection refused, `read` | `read http://127.0.0.1:9/ --json` | `Read request failed: ... tcp connect error: Connection refused (os error 61)` |
| HTTP 404, `read` | `read https://example.com/nope-404 --json` | `Read failed with HTTP 404` |
| `--require-md` unmet | `read https://example.com --require-md` | `✗ Expected text/markdown, got text/html` |
| Request timeout, `read` | `read http://127.0.0.1:18765/slow --timeout 3000 --json` | `Read request failed: ... operation timed out` (after 3.0 s) |
| DNS failure, `open` | `open https://nonexistent.invalid/ --json` | `Navigation failed: net::ERR_NAME_NOT_RESOLVED` (4.3 s, includes Chrome launch) |
| Refused, `open` | `open http://127.0.0.1:59999/ --json` | `Navigation failed: net::ERR_CONNECTION_REFUSED` |
| Browser-blocked port, `open` | `open http://127.0.0.1:9/ --json` | `Navigation failed: net::ERR_UNSAFE_PORT` |
| Non-http scheme, `read` | `read file:///tmp/ab/f.txt --json` | `Unsupported read URL scheme 'file': use http or https` |
| Domain not allowed | `--allowed-domains example.com read https://example.org/ --json` | `Domain 'example.org' is not in the allowed domains list` |
| Unknown flag | `open <url> --timeout 3000 --json` | `{"error":"unknown flag '--timeout' for open\nUsage: agent-browser open [url]","success":false,"type":"invalid_value"}` (note: no `data` key) |
| Navigation never answers | `open http://127.0.0.1:18765/slow --json` | `Failed to read: Resource temporarily unavailable (os error 35) (the command reached the daemon but no response came back; it may or may not have run, so it was not retried)`, `"code":"outcome_unknown"`, after 30.1 s |
| `--cdp` to a closed port | `--cdp 9334 open https://example.com --json` | `CDP connection failed: All CDP discovery methods failed for 127.0.0.1:9334: ...` (2.1 s) |

I observed no exit code other than 0 and 1 from `read`, `open`, `get`, `batch`, `close`. A caller cannot tell
DNS, timeout and HTTP errors apart by exit code. It has to match `error` text, or `code`, or read the `status`
of a successful `read`. `read` follows redirects (`finalUrl` is reported) but I did not test redirect loops.

## Timeouts

- `read --timeout <ms>` sets the HTTP request timeout (S2). Verified: a 3000 ms timeout against a server that
  never answers failed at 3.0 s.
- `open` accepts no `--timeout` (unknown flag, see above).
- `AGENT_BROWSER_DEFAULT_TIMEOUT` (config `defaultTimeout`): "Default timeout in ms. Keep below 30000 to avoid
  IPC timeouts." Default 25000 (S5). Applies to waits and actions (S2: "A load-state wait runs for its whole
  timeout budget, taken from `--timeout` or `AGENT_BROWSER_DEFAULT_TIMEOUT`").
- **[live]** `open` of a URL whose server accepts the connection and then sends nothing returned after 30 s with
  `outcome_unknown`, both with the default and with `AGENT_BROWSER_DEFAULT_TIMEOUT=3000` set on a fresh daemon.
  So I could not make `open` time out faster than the 30 s CLI-to-daemon IPC limit. The daemon and Chrome were
  still running afterwards, with a `page_wedged` warning for the tab. A wrapper needs its own kill timer and a
  `close` in a `finally`.
- Idle shutdown is a separate timer, see below.

## Daemon lifecycle

S1: "The CLI sends each command to a background daemon that starts on the first command and controls the
browser over the Chrome DevTools Protocol. Each `--session` gets its own daemon and browser. By default, the
daemon closes a headless browser and exits after one hour without commands."

**[live]**:

- `read <url>` starts **no Chrome** but does start a daemon, and leaves it running. Repeated twice from a clean
  state: `session list` → `No active sessions`, then `read https://example.com`, then `session list` →
  `Active sessions: → default`, with one `agent-browser` process and zero Chrome processes. The JSON says
  `"browserLaunched":false`. `close` removes it. So even the no-browser path needs a `close`.
- `open <url>` launches the daemon and a headless Chrome. The CLI returns, both keep running:
  ```
  $ agent-browser session list
  Active sessions:
  → default
  ```
  Chrome flags seen in `ps`: `--headless=new --remote-debugging-port=0 --user-data-dir=<tmpdir>/agent-browser-chrome-<uuid> --window-size=1280,720 --no-first-run ...`. The profile is a fresh temp dir, not the user's profile.
- State files per session in `~/.agent-browser/`: `default.pid`, `default.sock`, `default.lock`,
  `default.target`, `default.config`, `default.engine`, `default.stream`.
- `close` stops Chrome and the daemon; `ps` showed 0 processes afterwards. `close` with nothing running is a
  no-op with exit 0 (plain: `✓ Browser closed`; JSON `"closed":true`).
- `close --all` closed two named sessions (`a`, `b`) in one call.
- `--idle-timeout 3s` (default 1h, `0` disables; env `AGENT_BROWSER_IDLE_TIMEOUT_MS`): the session had disappeared
  from `session list`, and the processes were gone, 8 s after the last command (checked once, at 8 s).
- After a failed or timed-out command the daemon and Chrome stay up. Always run `close` (or `close --all`).
- `--session <name>` / `AGENT_BROWSER_SESSION` gives each caller its own daemon and Chrome. `AGENT_BROWSER_MAX_SESSIONS` caps live daemons (S5).
- `doctor` cleans stale sockets and pid files on each run (S2).

## Installed and version detection

```
$ agent-browser --version        # also: -V
agent-browser 0.45.0
exit 0
$ agent-browser --version --json
agent-browser 0.45.0             # --json ignored
$ agent-browser version
Unknown command: version        # exit 1
$ env PATH=/usr/bin:/bin sh -c 'command -v agent-browser; echo $?'
1
```

- Parse with `^agent-browser (\d+\.\d+\.\d+)`. Missing binary: `command -v` exits 1 (as shown); `spawn` would report `ENOENT` (not tested).
- `agent-browser doctor --offline --quick --json` returns `{"checks":[...],"success":true,"summary":{"fail":0,"pass":8,"warn":0}}`
  and its first check is `{"id":"env.version","message":"CLI version 0.45.0 (macos aarch64)","status":"pass"}`.
  Exit 0 on pass, 1 on any fail (S2, S6). Slower than `--version`; use it for a capability check, not detection.
- **Version skew is real.** This machine also has a global `agent-browser 0.27.0` on `PATH`
  (`~/.local/state/fnm_multishells/.../bin/agent-browser`), and `npx --no-install agent-browser --version` from
  another directory printed `0.27.0`. That build has no `read` command **[live]**:
  ```
  $ agent-browser read https://example.com      # 0.27.0
  Unknown command: read
  exit 1
  ```
  A wrapper must compare the version and treat `read` as available from some minimum version. I did not
  bisect which release added `read`. The version-matched docs the CLI ships (`skills get core`) are the
  authority per install (S8: "Skills ship with the CLI (always version-matched)").
- Chrome presence is a second check. At launch agent-browser uses the browser from `agent-browser install`
  first, then falls back to system Chrome, Chrome Canary, Chromium and Brave in `/Applications` and
  `~/Applications`, then Puppeteer and Playwright caches (S9). `doctor` on this machine reported
  `chrome.installed: Brave Browser 156.1.98.63 at /Applications/Brave Browser.app/...` even though I had set
  `AGENT_BROWSER_EXECUTABLE_PATH` to the scratch Chrome for Testing, so do not trust that field under an
  override. If no browser exists, the first `open` fails; I did not capture that message.

## Attaching to a running Chrome

S3: "`--cdp <port|url>`" accepts a port (→ `http://127.0.0.1:{port}/`), an `http(s)://` URL, or a `ws(s)://`
URL. `agent-browser connect 9222` attaches once and later commands reuse it; "The session stays attached until
`agent-browser close`." If the port is not open yet, `connect` and `--cdp` "wait up to 2 seconds".
`--cdp-headers <json>` adds headers to discovery and the WebSocket handshake.

**[live]** `--cdp` against my scratch Chrome (headless, `--remote-debugging-port=9333`):

```
$ agent-browser --cdp 9333 open https://example.com --json
{"success":true,"data":{"lifecycle":{...,"launched":true,...},"targetId":"41C5...","title":"Example Domain","url":"https://example.com/"},"error":null}   # 10.7 s, first attach
$ agent-browser --cdp 9333 get text body        # prints the page text
$ agent-browser --cdp 9333 close                # ✓ Browser closed
$ curl -s localhost:9333/json/version           # still answers: the attached Chrome was left running
```

`close` on an attached browser detaches and leaves the browser running (S8: "externally connected browsers
are not owned"). Chrome has to be started with a remote debugging port first (S3 example:
`google-chrome --remote-debugging-port=9222`).

`--auto-connect` (S3): "discover and connect to a running Chrome instance without specifying a port". It reads
Chrome's `DevToolsActivePort` file from the **default user data directory**, then HTTP discovery, then probes
ports 9222 and 9229. Chrome 144+ shows a remote-debugging permission prompt on first connection and
auto-connect "waits up to 20 seconds for approval"; the command then fails with a message asking to approve
and retry. Config/env: `AGENT_BROWSER_AUTO_CONNECT`, `--no-auto-connect` undoes it. **I did not run it** (see
below). For a fetch strategy the consequences are: it uses the user's real profile and cookies, it needs a
human click on Chrome 144+, and it blocks up to 20 s.

Shared-browser tab handling: pass `--pin-tab` so each session gets its own tab and cannot hijack another's
(S3). Without it, `open` navigates the active tab of the attached browser, which in a user's Chrome is
whatever tab the user has in front.

## Security notes

- **No restrictions by default** (S4: "By default, agent-browser imposes no restrictions on navigation,
  actions, or output"). **[live]**: `read http://127.0.0.1:18765/js` worked (loopback), and `open
  file:///tmp/ab/f.txt` then `get text body` printed the file's contents. `read` itself rejects `file://`.
  `read http://169.254.169.254/` failed here only because there was no route. A URL that comes from an agent or
  from page content is an SSRF and local-file-read vector unless `--allowed-domains` is set. A caller must
  validate scheme and host itself before passing a URL.
- **`--allowed-domains <list>`** (S4) blocks navigation, sub-resource requests, WebSockets and similar to other
  domains. **[live]** it also gates `read` (`Domain 'example.org' is not in the allowed domains list`). It is
  rejected with attached browsers: `--allowed-domains example.com --cdp 9333 open ...` →
  `CDP connection failed: --allowed-domains is not supported with --cdp because WebRTC containment cannot be
  installed before existing page scripts run`. S4 lists the same for `--auto-connect`, `--profile`, `--restore`
  and `--state`. So the allowlist and "reuse the user's Chrome" are mutually exclusive.
- **Prompt injection**: page text goes to the model. `--content-boundaries` wraps output in nonce markers
  **[live]**:
  ```
  --- AGENT_BROWSER_PAGE_CONTENT nonce=27da224a700c19c748cb94f59091102a origin=https://agent-browser.dev/ ---
  ---
  title: "agent-browser"
  description: 
  [truncated: showing 40 of 1965 chars. Use --max-output to adjust]
  --- END_AGENT_BROWSER_PAGE_CONTENT nonce=27da224a700c19c748cb94f59091102a ---
  ```
  S4 calls boundaries "defense-in-depth". `--max-output <chars>` caps size (`truncated` in JSON).
- **Attaching to the user's Chrome exposes their logged-in state.** Any page the agent opens runs with their
  cookies. S4 offers `--action-policy` and `--confirm-actions` to gate `eval`, downloads and uploads, but
  `read` and `open` are not gated by default.
- **Local state**: `~/.agent-browser/` holds sockets and pid files; saved auth/state files are encrypted only
  when `AGENT_BROWSER_ENCRYPTION_KEY` is set (S4, S6). A fetch-only integration does not need `auth`,
  `--restore`, `--state` or `--profile`.
- **Outbound requests the CLI makes itself**: when a command drives Chrome it may fetch the Chrome Releases
  blog to look for CVEs in an outdated browser (S4, "Browser version check"); `AGENT_BROWSER_NO_VERSION_CHECK=1`
  turns it off. `install` downloads Chrome for Testing from `storage.googleapis.com`. The npm postinstall may
  download the native binary from GitHub releases (read in `scripts/postinstall.js`; here the platform package
  was already present). npm printed `allow-scripts ... postinstall ... not yet covered` for it, and the CLI still
  ran, since the launcher links the binary on first run (comment in `scripts/postinstall.js`).
- **Project config**: a `./agent-browser.json` in the working directory is auto-loaded, but only
  `headed`, `json`, `debug`, `userAgent`, `hideScrollbars`, `annotate`, `colorScheme`, `maxOutput`,
  `screenshotQuality`, `screenshotFormat`, `idleTimeout` are honoured (S4, S5). Run the CLI with a fixed `cwd`
  or `--config <path>` to keep a hostile checkout from changing output flags.
- License Apache-2.0 (S1).

## What this means for a fetch strategy (inputs for #58)

These are observations, not a design.

1. Two different capabilities hide behind one tool: `read <url>` is a lightweight HTTP fetch (markdown-first,
   no JS); `open` + `read` is a real browser. Only the second matches "rendered".
2. For the rendered path a wrapper should run `batch --json --bail "open <url>" "wait ..." "read"` with an
   isolated `--session`, enforce its own deadline above 30 s, parse `data`/`error`, and always `close` that
   session.
3. Gate on `agent-browser --version` and a minimum version; the `read` command is missing in 0.27.0.
4. Validate the URL (http/https only, host policy) before the call. Set `--allowed-domains` unless the
   caller deliberately uses `--cdp`.
5. `--cdp` is workable against a Chrome the user (or pi) started with a debugging port. `--auto-connect` should
   be opt-in only, because of the profile, prompt and 20 s wait.

## What I could not verify

- **`agent-browser install` end to end.** It downloaded to 45–60 % and died twice with
  `✗ Download error: error decoding response body: request or response body error: operation timed out`
  after three retries (192 MB zip, about 1 MB/s on this link). The same URL downloaded fully with `curl -C -`
  in 3 min 8 s. I used that Chrome instead. So the install location, the exact download timeout, and the
  post-install launch path (`~/.agent-browser/browsers/...`) were not observed.
- **`--auto-connect`.** Not run, because it reads the default Chrome user data directory and probes ports
  9222 and 9229 on localhost, which could attach to the user's own Chrome. Everything above comes from S3 and
  S8. The 20 s approval wait and the Chrome 144+ prompt are documented, not observed.
- **Attaching to a Chrome with a real profile** and `--cdp` against Chrome's default user-data-dir rules.
- **Any exit code other than 0 and 1** from the CLI, and exit codes for `wait`, `get` and `snapshot` failures.
- **A faster `open` timeout.** I found no flag or variable that shortened the 30 s navigation limit for a
  server that never replies. `AGENT_BROWSER_DEFAULT_TIMEOUT` may apply to other waits; I only tried it on
  `open`. A server that responds slowly with headers was not tried.
- **Which release added `read`.** 0.27.0 lacks it, 0.45.0 has it.
- **`read` on non-HTML bodies** (PDF, JSON), very large pages (`truncated` only seen with `--max-output`),
  redirect chains, and `llms.txt` / `--llms` behaviour.
- **Linux and Windows.** All runs are macOS arm64. S2 and S6 describe Linux `--with-deps` and a private Windows
  desktop; neither was exercised.
- **Cold-start cost on a clean machine.** The 4–10 s I measured for the first `open` includes launching an
  already-unzipped Chrome; first-run Chrome download time is separate (above).
- Why `read <url>` starts a daemon when it needs no browser. No source states it.
