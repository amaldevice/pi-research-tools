# Keyless Engine contracts — SearXNG, Exa MCP, DuckDuckGo

Ticket: [amaldevice/pi-research-tools#52](https://github.com/amaldevice/pi-research-tools/issues/52) ("Research: keyless Engine contracts and block signals"), part of map [#49](https://github.com/amaldevice/pi-research-tools/issues/49). It blocks #55 and #56.

Primary sources only: the vendor's own docs, source code, terms, and live responses. Live observations are
marked **[live]** and carry the request. They were made on 2026-12-09 between 00:53 and 00:54 UTC from one
macOS machine over IPv4 with `curl`: two requests to `mcp.exa.ai` (one `initialize`, one `tools/call`, plus one
extra `initialize` to get a session id), one to `html.duckduckgo.com`, one to a public SearXNG instance. No
loops, no retries. Section 5 lists what could not be verified.

## Source index

| ID | Source |
|---|---|
| S1 | Exa — Exa MCP (install, authentication, tools, troubleshooting) — https://docs.exa.ai/reference/exa-mcp |
| S2 | Exa — Authentication for agents (`auth.md`) — https://exa.ai/auth.md |
| S3 | Exa — Error codes — https://exa.ai/docs/admin/error-codes.md |
| S4 | Exa — Billing and rate limits — https://exa.ai/docs/admin/billing.md |
| S5 | Exa — Terms of Service (PDF, 8 pages, no "Last Revised" date in the extracted text) — https://exa.ai/terms → https://exa.ai/assets/Exa_Labs_Terms_of_Service.pdf |
| S6 | exa-labs/exa-mcp-server `README.md` — https://github.com/exa-labs/exa-mcp-server/blob/main/README.md |
| S7 | exa-labs/exa-mcp-server `api/mcp.ts` (hosted-server request handler, rate limiting) — https://github.com/exa-labs/exa-mcp-server/blob/main/api/mcp.ts |
| S8 | exa-labs/exa-mcp-server `src/utils/errorHandler.ts` (tool-level 429 shape) — https://github.com/exa-labs/exa-mcp-server/blob/main/src/utils/errorHandler.ts |
| S9 | SearXNG — Search API — https://docs.searxng.org/dev/search_api.html |
| S10 | SearXNG — `search:` settings (`formats`, `suspended_times`) — https://docs.searxng.org/admin/settings/settings_search.html |
| S11 | SearXNG — bot detection and `ip_limit` — https://docs.searxng.org/src/searx.botdetection.html |
| S12 | SearXNG — `searx/webapp.py` (`/search` handler) — https://github.com/searxng/searxng/blob/master/searx/webapp.py |
| S13 | SearXNG — `searx/webutils.py` (`get_json_response`, `get_translated_errors`) — https://github.com/searxng/searxng/blob/master/searx/webutils.py |
| S14 | SearXNG — `searx/limiter.py`, `searx/botdetection/_helpers.py`, `.../ip_limit.py`, `.../http_user_agent.py` — https://github.com/searxng/searxng/tree/master/searx |
| S15 | DuckDuckGo — Terms of Service (last updated January 7, 2025) — https://duckduckgo.com/duckduckgo-help-pages/company/terms-of-service |
| S16 | DuckDuckGo — Acceptable Use Policy — https://duckduckgo.com/acceptable-use |
| S17 | DuckDuckGo — `robots.txt` on both hosts — https://duckduckgo.com/robots.txt and https://html.duckduckgo.com/robots.txt |

`exa-labs/exa-mcp-server` was read at commit `54b04a6` (2026-12-02). SearXNG docs and source were read from
`master` (docs banner: `2026.12.6+410179429`).

## TL;DR

| | Exa MCP | SearXNG | DuckDuckGo `html.` |
|---|---|---|---|
| Keyless? | Yes, search and fetch only, at a free rate limit — S1, S2, S6; **[live]** | Yes, but the instance must list `json` in `search.formats` — S9, S10 | No official API. Scraping the no-JS HTML endpoint works only until the bot check fires — **[live]** |
| Endpoint | `POST https://mcp.exa.ai/mcp` (MCP streamable HTTP, JSON-RPC) — S1 | `GET` or `POST {instance}/search?q=…&format=json` — S9 | `POST https://html.duckduckgo.com/html/` with `q=…` — **[live]** |
| Numeric limit | Not published. Source defaults: 2 QPS and 50 tool calls per day per IP; the deployed values are unverified — S7 | Instance-defined. Limiter defaults when enabled: 4 non-HTML requests per hour per IP — S11, S14 | Not published |
| Block signal | HTTP 429 plus JSON-RPC `-32000`; tool-level `isError` with `_meta["ai.exa/rateLimited"]`; HTTP 403 on IPv6 or proxied paths (doc only) | HTTP 403 (format off), HTTP 429 (limiter), HTTP 200 HTML challenge page (**[live]**), HTTP 200 JSON with `unresponsive_engines` | **HTTP 202** with an `anomaly-modal` HTML challenge (**[live]**) |
| Terms posture | Terms forbid bots and scrapers on the Services, but the docs invite keyless MCP use. Ambiguous (section 1.5) | n/a, third-party instance admins set the rules | Terms and AUP do not name scraping. `duckduckgo.com/robots.txt` disallows `/html` and `/lite`. `html.duckduckgo.com/robots.txt` allows all. Conflict (section 3.5) |

---

## 1. Exa MCP

### 1.1 What works without a key

- The hosted server is `https://mcp.exa.ai/mcp`. "No API key is needed to try search and fetch, at a free rate limit." — S1.
- S1's authentication table lists three modes. **Keyless**: "Trying search and fetch at a free rate limit, without sign-in or API key. Agent tools are unavailable." **OAuth**: `https://mcp.exa.ai/mcp?login`. **API key**: `x-api-key` header.
- S6 adds that a key can also go on the URL as `?exaApiKey=…` or in `Authorization: Bearer …`. S2 repeats the three modes and names the keyless one "Rate-limited MCP search and fetch tools".
- Default tools are `web_search_exa` and `web_fetch_exa`. `web_search_advanced_exa` is opt-in through `?tools=…` and "does not require authentication, although authenticated connections use your own plan and rate limits" — S1. `agent_run` and `agent_run_status` need OAuth or a key — S1.
- An explicit `tools` list replaces the defaults, so it must name `web_search_exa` and `web_fetch_exa` again — S1.

**[live]** Confirmed. `POST https://mcp.exa.ai/mcp` with no credentials, `Content-Type: application/json`, `Accept: application/json, text/event-stream`:

- `initialize` returned `HTTP/2 200`, `content-type: text/event-stream`, an `mcp-session-id` response header, and one SSE event `event: message` / `data: {"result":{"protocolVersion":"2025-03-26",…,"serverInfo":{"name":"exa-search-server","version":"3.7.0"}},"jsonrpc":"2.0","id":1}`.
- `tools/call` with `{"name":"web_search_exa","arguments":{"query":"SearXNG search API format json","numResults":2}}` and the `Mcp-Session-Id` header returned `HTTP/2 200`, SSE, and `result.content[0]` of `{"type":"text","text":"Title: …\nURL: …\nPublished: …\nAuthor: …\nHighlights:\n…"}`. The text is a flat string, one block per result, not structured JSON.

### 1.2 Request contract

| Item | Value | Source |
|---|---|---|
| Transport | MCP streamable HTTP, JSON-RPC 2.0 over `POST`. Responses are SSE (`text/event-stream`) | S6, **[live]** |
| Required request headers | `Accept: application/json, text/event-stream` (what the probe sent; the MCP spec requires both) | **[live]** |
| Session | `Mcp-Session-Id` is returned on `initialize` and echoed by the probe on `tools/call`. Whether a session is mandatory was not tested | **[live]** |
| Direct IPv4 | "Keyless access requires an IPv4 connection made directly to `https://mcp.exa.ai/mcp`. From IPv6 or a proxied network path, sign in with OAuth or add an API key." | S1 (Troubleshooting, "Forbidden error (403) without an API key") |
| Tool names | `web_search_exa`, `web_fetch_exa` | S1, S6 |

### 1.3 Free limit

S1 and S2 say only "a free rate limit". **No numeric limit is published in the docs.**

The hosted-server source gives defaults (S7, `api/mcp.ts`):

- Per-IP limits apply to keyless callers only. "Users who provide their own API key via ?exaApiKey= bypass rate limiting." Only `tools/call` is counted, not `initialize` or `tools/list`. A batch charges one token per `tools/call` member.
- `RATE_LIMIT_QPS` defaults to `2`, as a sliding window of `1 s`. `RATE_LIMIT_DAILY` defaults to `50`, as a fixed window of `1 d`. Both are environment variables, so the production values may differ. The limiters switch off if the Upstash Redis variables are unset, and the handler fails open if the limiter call throws.
- The response hides which limit tripped. S7 sets `X-RateLimit-Limit: 0` and `X-RateLimit-Remaining: 0` on purpose "to prevent users from inferring which limit they hit (QPS vs daily)".

The "10 QPS" on the Starter plan in S4 is the limit for an API key on a free account. It does not describe the keyless MCP limit. Do not reuse it.

### 1.4 Failure and block signals

| Signal | Where | Meaning | Source |
|---|---|---|---|
| HTTP `429`, `Content-Type: application/json`, body `{"jsonrpc":"2.0","error":{"code":-32000,"message":"You've hit Exa's free MCP rate limit. … Create API key at https://dashboard.exa.ai/api-keys …"},"id":null}`, headers `Retry-After: <s>`, `X-RateLimit-Limit: 0`, `X-RateLimit-Remaining: 0`, `X-RateLimit-Reset: <ts>` | Transport-level. The per-IP limiter in the hosted server | S7 (`createRateLimitResponse`); S1 "Rate limit error (429)": "The connection is using Exa's free rate limits" |
| HTTP `200` with `result.isError: true`, `result._meta["ai.exa/rateLimited"] === true`, text starting "You've hit Exa's free MCP rate limit." | Tool-level. Exa's upstream API returned 429 for a keyless call | S8 (`RATE_LIMITED_META_KEY = "ai.exa/rateLimited"`, `handleRateLimitError`) |
| HTTP `403` without an API key | IPv6 or proxied path. The 403 body was not observed | S1 Troubleshooting only. Not reproduced, and not in S7 (so it is likely enforced in front of the handler) |
| HTTP `401` with `WWW-Authenticate` (`resource_metadata=…`, `error="invalid_token"` for a bad JWT) | Auth required (`?login`, `/mcp/oauth`, plugin clients, or a tool that needs a key such as `agent_run`) or a bad token | S7 (`create401Response`); S1 "Agent is missing or asks for authentication" |
| HTTP `400` JSON-RPC `-32700 Parse error` | `Content-Type: application/json` with an unparsable body | S7 (`createParseErrorResponse`) |
| `isError: true` without the `_meta` flag | Other upstream failure (for example `ExaError` with a retry hint and timestamp) | S8 (`handleError`) |
| Upstream codes `402`, `403`, `500`, `503`, `504` | API error table. Written for `api.exa.ai`; whether the MCP passes them through unchanged was not tested | S3 |

Classification for a fan-out client: HTTP 429 and `_meta["ai.exa/rateLimited"]` are the same condition (limit reached, back off or switch Engine). HTTP 403 with no key is a network-path problem, not a limit.

### 1.5 Terms

- S5 §1.1(b) grants "a non-exclusive, non-transferable, non-sublicensable, worldwide, revocable right and license to use our APIs for the limited purposes set forth in the documentation", requires compliance with "technical documentation, usage guidelines, call volume limits", and reserves audit and termination rights.
- S5 §4.2 (restrictions) forbids, among other things: "use automation software (bots)…", "use any robot, spider, crawlers, scraper, or other automatic device, process, software or queries that intercepts, 'mines,' scrapes, extracts, or otherwise accesses the Services to monitor, extract, copy or collect information or data from or through the Services", "circumvent… any technological measure", "access or use the Services in any manner that could disable, overburden…", "resell, lease or sublicense the Services", and "access, use or exploit the Services (including Output) to develop any competitive product or service".
- S5 reserves the right to suspend or delete accounts for suspected breach.
- Reading: the documentation (S1) explicitly offers the hosted MCP to MCP clients without a key, and S5 licenses API use "set forth in the documentation". A model-driven client calling `web_search_exa` is therefore the documented use. The same restriction list bars scraping and reselling. This tool is a client of the documented endpoint, not a scraper of Exa, but a fan-out wrapper that serves other people's traffic from one IP, or hides the 429 by rotating IPs or proxies, would sit outside that reading. This is a reading of the text, not legal advice. S5 contains no clause specific to the keyless MCP.

---

## 2. SearXNG

### 2.1 Contract

S9: "SearXNG supports querying via a simple HTTP API. Two endpoints, `/` and `/search`, are supported for both GET and POST methods." `GET` takes query parameters. `POST` takes `application/x-www-form-urlencoded`.

```
curl 'https://searx.example.org/search?q=searxng&format=json'
curl -X POST 'https://searx.example.org/search' -d 'q=searxng&format=csv'
```

Parameters (S9): `q` (required), `categories`, `language`, `page` (default 1), `time_range` (`day`|`month`|`year`), `format` (`json`|`csv`|`rss`), `safesearch` (`0`|`1`|`2`), `theme`.

### 2.2 What the instance must enable

- "Supported formats are defined in `settings.yml`, under the `search:` section. Requesting an unset format will return a 403 Forbidden error. Be aware that many public instances have these formats disabled." — S9.
- The default is `formats: [html]` only (S10: `formats:\n- html`). To use JSON the admin adds `json` to that list. S10 lists `html`, `csv`, `json`, `rss` as the valid values.
- S12 shows the check in the `/search` handler: `if output_format not in settings['search']['formats']: flask.abort(403)`. It runs **before** the query is read. A bare 403 therefore means "format not enabled", not "your query was bad".
- Note on the first lead: the order is slightly different from the lead's wording. An *unset* `format` parameter means `html` (S12: `form.get('format', 'html')`), which is allowed by default and returns an HTML page, not a 403. The 403 occurs when the `format` you ask for (for example `json`) is absent from `search.formats`.
- Unknown `format` values are coerced to `html` (S12: `if output_format not in OUTPUT_FORMATS: output_format = 'html'`).

### 2.3 Response shape (`format=json`)

S13 `get_json_response` builds the body as:

```
{ "query": str,
  "results": [ ...Result.as_dict() ],
  "answers": [...], "corrections": [...], "infoboxes": [...], "suggestions": [...],
  "unresponsive_engines": [ [engine_name, translated_error_text], ... ] }
```

Notes from the source (S13): `unresponsive_engines` is a sorted list of `[engine, message]` pairs. The message is prefixed `Suspended: ` when the engine is currently banned. The per-result fields (`title`, `url`, `content`, `engine`, …) come from `Result.as_dict()` and were not enumerated here (see section 5).

Other JSON bodies (S12): a missing or empty `q` returns HTTP 400 with `{"error": "No query"}`. A `SearxParameterException` returns HTTP 400 with `{"error": <message>}`. Any other exception returns HTTP 500 with `{"error": "search error"}`.

### 2.4 Failure and block signals

| Signal | Cause | Source |
|---|---|---|
| HTTP `403`, empty or Flask error body | `format` not in the instance's `search.formats` | S9, S12 |
| HTTP `429`, body `Too Many Requests` | Instance limiter (`server.limiter: true`, or `public_instance`) rejected the request. Triggers include: `User-Agent` missing or matching the bot regex (which includes `curl`, `python-requests`, `Go-http-client`, `HeadlessChrome`, …), `Accept` without `text/html`, missing `Accept-Language`, `Connection: close`, bad `Sec-Fetch-*`, burst limits (`BURST_MAX = 15` per 20 s, `LONG_MAX = 150` per 600 s), IP block list | S11, S14 (`too_many_requests` returns `('Too Many Requests', 429)`) |
| HTTP `429`, body `IP is on BLOCKLIST - …` | The client IP is in `botdetection.ip_lists.block_ip` | S14 (`limiter.py`) |
| HTTP `429` on every non-HTML call after four per hour | `ip_limit.API_MAX = 4` per `API_WINDOW = 3600 s`, applied when `format != html`. Needs Valkey. These are module defaults, an instance can differ | S11, S14 (`ip_limit.py`) |
| HTTP `200`, `application/json`, `results: []`, non-empty `unresponsive_engines` | The instance answered but the upstream engines failed, were banned, or hit CAPTCHA. Looks like a clean empty success unless `unresponsive_engines` is read | S13. Suspension times in S10: `SearxEngineAccessDenied` 86400 s, `SearxEngineCaptcha` 86400 s, `SearxEngineTooManyRequests` 3600 s |
| HTTP `400`, `{"error": …}` | Bad parameters or no query | S12 |
| HTTP `500`, `{"error": "search error"}` | Server exception | S12 |
| HTTP `200`, `content-type: text/html`, body is a "Verifying your browser…" page (no-JS fallback "sent to the image captcha") | A gate in front of the instance (reverse proxy or WAF). Not part of SearXNG's own limiter | **[live]** `GET https://searx.be/search?q=searxng&format=json` with `User-Agent: pi-research-probe/0` returned `200`, 11354 bytes, `content-type: text/html`, `<title>Verifying your browser…</title>`, `<meta name="robots" content="noindex, nofollow">` |

The last row is a block signal that no SearXNG doc mentions. It returns **200**, so a client that checks only the status code gets HTML where it expected JSON. Check `content-type` (or try `JSON.parse`) before trusting a 200.

---

## 3. DuckDuckGo

### 3.1 Endpoint

DuckDuckGo publishes **no documented API for web-search results** that was found. Plain HTML scraping is the only keyless route. S17 and the probe show two no-JS endpoints exist: `https://html.duckduckgo.com/html/` and `/lite`. The probe used the first.

**[live]** One request:

```
POST https://html.duckduckgo.com/html/
User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36
body: q=searxng documentation
```

### 3.2 What the bot check looks like

**[live]** Response to that request: **`HTTP/2 202`**, `server: nginx`, `content-type: text/html; charset=UTF-8`, 15138 bytes. The body is an anomaly challenge page, not results:

- Visible text: "Unfortunately, bots use DuckDuckGo too." and "Select all squares containing a duck:". It also shows a support address of the form `error-lite+…@duckduckgo.com`.
- Markup: a `div.anomaly-modal` with `anomaly-modal__box`, `__check`, `__image` (nine tiles), `__puzzle`, `__submit`.
- Two `<form>` elements (`#img-form`, `#challenge-form`) with `method="POST"` and `action="//duckduckgo.com/anomaly.js?sv=html&cc=sre&…&q=<query>&o=<opaque token>&r=ase"`.
- No `result__a` or `result__snippet` markers were present.

The first lead is confirmed: the status is 202, not 200, so a client that treats any 2xx as success reads a challenge page as "no results". Detect it by status `202` and also by body markers (`anomaly-modal`, `anomaly.js`, "bots use DuckDuckGo too"), because the status could change.

The probe did not solve or submit the challenge, and none of the form values are recorded here.

### 3.3 Other signals

The lead lists 403, 429, and 5xx as further signals. **None of these were observed**, and no DuckDuckGo document describing them was found. Treat them as plausible but unverified (section 5). The one verified signal is the 202 plus the anomaly page.

### 3.4 Success shape

Not observed. The only response received was the challenge page, so the HTML structure of real results (class names, the redirect-wrapped result links, pagination fields) is **not verified here**. Anything written for a parser must first be checked against saved fixtures from a working session.

### 3.5 Terms and robots

- S15 (last updated January 7, 2025): "We expect you to use our Services as authorized, or we may otherwise suspend access", and the user must comply with the Acceptable Use Policy. The extracted text names no ban on automated access or scraping.
- S16 (Acceptable Use Policy) forbids, among other things: unauthorized access ("any form of 'hacking'"), framing or inline-linking the services, "Sell or resell any portion of the services", and interfering with or disrupting "the integrity or performance of the services". It states the list "is not exhaustive" and reserves the right to suspend "users who we deem in violation of the spirit of these conditions".
- S17: `https://duckduckgo.com/robots.txt` has `User-agent: *` with `Disallow: /lite` and `Disallow: /html`. `https://html.duckduckgo.com/robots.txt` has `User-agent: *` with `Allow: /` (comment: "Ensure all paths are crawled so their noindex tags/headers are respected") and lists a sitemap. The two files disagree. The endpoint a client calls is on the `html.` host, but the apex-host rule names that path explicitly.
- Reading: no document grants a licence to query `/html/` programmatically, the apex `robots.txt` asks crawlers not to, and DuckDuckGo shows an active bot defence. The issue map already treats DuckDuckGo as "opt-in". The evidence supports that: it should not be a default Engine and its failures should be reported as blocks, not empty results. This is a reading of the text, not legal advice.

---

## 4. Implications for the Engine contract

These follow from the sections above and are inputs for #55 and #56, not decisions.

1. **Do not trust HTTP 200/202 as success for any of the three.** SearXNG can return a 200 HTML gate page or a 200 JSON body with only `unresponsive_engines`. DuckDuckGo returns a 202 challenge. Exa returns a 200 `isError` result with `_meta["ai.exa/rateLimited"]`. A shared "result looks like results" check is needed per Engine.
2. **A distinct "blocked" state beats "empty".** All three have a signal that looks like an empty or malformed success until the body is read. This matches the repo's rule that a Partial failure is never silent (`GLOSSARY.md`).
3. **Exa 429 has two spellings** (transport 429 and tool-level `isError` + `_meta`). A client that handles only one will misclassify the other.
4. **SearXNG needs a startup or first-call probe** for "is `json` enabled": a bare 403 from `/search?format=json` is that answer (S12). `Retry-After` is absent from the SearXNG 429 (`too_many_requests` sets none), so the back-off must come from the client.
5. **Send a browser-like `User-Agent` and `Accept: text/html`-compatible headers to SearXNG only if the instance owner allows it.** The limiter flags `curl` and `python-requests` as bots by default (S11). Whether to disguise the client is a policy decision, not a research finding.

## 5. Could not verify

- **Exa MCP numeric free limit.** Not published. The source defaults (2 QPS, 50 per day per IP, S7) are environment-variable defaults read from the repository; the production values were not confirmed. No limit-exhaustion test was run (it would need a loop).
- **Exa 403 on IPv6 or proxied paths.** Documented in S1 only. Not reproduced: the probe ran over IPv4, direct. The 403 body and any `WWW-Authenticate` or `Retry-After` header are unknown.
- **Exa session requirement.** The probe sent a session id on `tools/call`. Stateless calls without one were not tested. Exa MCP `tools/list` and the `web_fetch_exa` result shape were not probed.
- **Exa keyless terms.** S5 has no clause specific to the keyless MCP or to MCP clients, and the PDF text has no revision date. If an MCP-specific terms page exists, it was not found.
- **DuckDuckGo success path.** The one probe returned the challenge page, so result markup, pagination, and region parameters were not observed. A second request was not made, to stay within the "one or two probes" limit.
- **DuckDuckGo 403, 429, 5xx signals** and any quota. No source describes them and none were observed. The lead's mention of them is unconfirmed.
- **DuckDuckGo `/lite`** behaviour. Only referenced in S17.
- **DuckDuckGo terms on automation.** The ToS and AUP text extracted for this note contain no explicit scraping clause. Other pages on `duckduckgo.com` (the privacy policy, any developer pages) were not searched.
- **SearXNG per-result JSON fields.** `Result.as_dict()` was not read. Only the top-level shape (S13) is recorded.
- **SearXNG instance variance.** One public instance (`searx.be`) was probed once, with a non-browser `User-Agent`. The "Verifying your browser…" page there is that operator's gate. Other instances' behaviour (403, 429, or working JSON) was not sampled, so the share of public instances with JSON enabled is unmeasured.
- **SearXNG limiter defaults on a given instance.** `API_MAX = 4` and the burst constants are module defaults (S11). Operators can change them in `limiter.toml`, and the limiter is off unless `server.limiter` or `public_instance` is set.
- **Live behaviour changes over time.** All **[live]** facts are single observations from 2026-12-09.
