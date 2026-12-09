# Keyed Engine contracts — Tavily, Exa, Parallel, TinyFish

Ticket: [amaldevice/pi-research-tools#51](https://github.com/amaldevice/pi-research-tools/issues/51) ("Research: keyed Engine contracts and quota signals"), child of #49. Blocks #55 and #56.

Primary sources only: official API docs, the vendors' OpenAPI specs, and their published terms. Every claim carries a
source ID. Nothing here used a real API key and no live API call was made, so **no response shape, header, or error
body below was observed on the wire**. Pages were read on 2026-12-09.

Sasmita (`~/dev/Sasmita/internal/websearch/providers.go`, `websearch.go`) was read as a reference implementation
only. Where it disagrees with the official docs, the docs win and the disagreement is listed in
[Disagreements with Sasmita](#disagreements-with-sasmita).

## Source index

| ID | Source |
|---|---|
| T1 | Tavily — Search endpoint reference + embedded OpenAPI — https://docs.tavily.com/documentation/api-reference/endpoint/search |
| T2 | Tavily — API headers — https://docs.tavily.com/documentation/api-headers.md |
| T3 | Tavily — Rate limits — https://docs.tavily.com/documentation/rate-limits.md |
| T4 | Tavily — API credits and plans — https://docs.tavily.com/documentation/api-credits |
| T5 | Tavily — Pricing — https://www.tavily.com/pricing |
| T6 | Tavily — Terms — https://www.tavily.com/terms |
| T7 | Tavily — Changelog (in `llms-full.txt`) — https://docs.tavily.com/llms-full.txt |
| E1 | Exa — OpenAPI spec (source of truth per Exa) — https://exa.ai/docs/exa-spec.yaml |
| E2 | Exa — Error codes — https://docs.exa.ai/reference/error-codes (same content at https://exa.ai/docs/admin/error-codes.md) |
| E3 | Exa — Billing and rate limits — https://exa.ai/docs/admin/billing.md |
| E4 | Exa — Pricing — https://exa.ai/pricing |
| E5 | Exa — Terms of Service (PDF) — https://exa.ai/terms-of-service → https://exa.ai/assets/Exa_Labs_Terms_of_Service.pdf |
| E6 | Exa — Search best practices (warnings and notices) — https://exa.ai/docs/search/best-practices.md |
| P1 | Parallel — Search API reference + embedded OpenAPI — https://docs.parallel.ai/api-reference/search/web.md |
| P2 | Parallel — Source policy — https://docs.parallel.ai/resources/source-policy.md |
| P3 | Parallel — Warnings and errors — https://docs.parallel.ai/resources/warnings-and-errors.md |
| P4 | Parallel — Rate limits — https://docs.parallel.ai/getting-started/rate-limits.md |
| P5 | Parallel — Pricing (docs) — https://docs.parallel.ai/getting-started/pricing.md |
| P6 | Parallel — Pricing (site) — https://parallel.ai/pricing |
| P7 | Parallel — Customer Terms and Conditions — https://parallel.ai/customer-terms |
| P8 | Parallel — Changelog — https://docs.parallel.ai/resources/changelog.md |
| P9 | Parallel — Search quickstart — https://docs.parallel.ai/search/search-quickstart.md |
| F1 | TinyFish — Search API — https://docs.tinyfish.ai/tinysearch/api/search.md |
| F2 | TinyFish — Search OpenAPI — https://agent.tinyfish.ai/v1/openapi/search |
| F3 | TinyFish — Error codes — https://docs.tinyfish.ai/error-codes.md |
| F4 | TinyFish — Search reference (limits, pricing) — https://docs.tinyfish.ai/tinysearch/reference |
| F5 | TinyFish — Authentication — https://docs.tinyfish.ai/authentication.md |
| F6 | TinyFish — Pagination how-to — https://docs.tinyfish.ai/tinysearch/how-to/paginate.md |
| F7 | TinyFish — Pricing page — https://www.tinyfish.ai/pricing |
| F8 | TinyFish — Terms — https://www.tinyfish.ai/terms |

## TL;DR

| | Tavily | Exa | Parallel | TinyFish |
|---|---|---|---|---|
| Call | `POST https://api.tavily.com/search` (T1) | `POST https://api.exa.ai/search` (E1) | `POST https://api.parallel.ai/v1/search` (P1) | `GET https://api.search.tinyfish.ai?query=…` (F1, F2) |
| Auth header | `Authorization: Bearer tvly-…` (T2) | `x-api-key: …` or `Authorization: Bearer …` (E1, E2) | `x-api-key: …` (P1) | `X-API-Key: …` (F2, F5) |
| Bad key | 401 (T1) | 401 `INVALID_API_KEY` (E2) | 401 (P3) | 401 `MISSING_API_KEY` / `INVALID_API_KEY` / `UNAUTHORIZED` (F3) |
| Rate limited | 429, optional `Retry-After` (T1, T3) | 429 `RATE_LIMIT_EXCEEDED`, `Retry-After` when present (E2, E3) | 429, no `Retry-After` documented (P3) | 429 `RATE_LIMIT_EXCEEDED`, `Retry-After` + `X-RateLimit-*` (F3) |
| Quota reached | 432 (key/plan limit), 433 (PayGo limit) (T1); 434 is a flex-tier capacity refusal, not quota (T3) | 402 `NO_MORE_CREDITS`, `API_KEY_BUDGET_EXCEEDED`, `TEAM_BUDGET_EXCEEDED` (E2) | 402 "Insufficient credit" (P3), or 429 "quota exceeded" (P3). Search-specific behaviour undocumented | 402 `INSUFFICIENT_CREDITS` (wallet), or 429 `RATE_LIMIT_EXCEEDED` with `details.reason: "free_allowance_exhausted"` and no `Retry-After` (F3, F4) |
| Service error | 500 (T1). 502/503/504 undocumented | 500, 503 `SERVICE_OVERLOADED` (not billed), 504 (E2) | 500, 502, 503 (P3); 408 sync timeout (P3) | 500 `INTERNAL_ERROR`; 502/503/504 `BACKEND_UNAVAILABLE` (F3) |
| Domain include/exclude | native (T1) | native (E1) | native, in `advanced_settings.source_policy` (P1, P2) | native (F1) |
| Recency | `time_range`, `start_date`/`end_date` (T1) | `startPublishedDate`/`endPublishedDate` (E1) | `source_policy.after_date` (P2) | `recency_minutes`, `after_date`/`before_date` (F1) |
| Free tier | 1,000 credits/month, 100 RPM (T4, T3) | $10/month + one-time $10, 10 QPS (E3) | $5/month, Build plan 600 RPM (P6, P4) | 12,000 searches/day, 30 RPM (F4) |
| Agent use of results | Intended path; storage terms unread (T6) | No clause bars LLM use; blanket bar on copying Services content (E5) | Allowed per end customer; caching/storing restricted (P7) | No LLM clause; bar on storing Site Content (F8) |

Classification rule that follows from the table: **branch on HTTP status first**. Tavily's own docs say to "use the HTTP
status and header for retry handling rather than matching the message text" (T3), and Exa says "Branch on the HTTP status
code first and treat unrecognized tags as additional detail" (E2). Two Engines (Parallel, TinyFish) reuse 429 for both
rate limit and quota, so a status-only classifier cannot always tell them apart. See
[Quota vs rate-limit](#quota-vs-rate-limit-how-to-tell-them-apart).

---

## 1. Tavily

### Endpoint and auth
- `POST https://api.tavily.com/search`; the OpenAPI declares `servers: https://api.tavily.com/`, `paths: /search: post` (T1).
- `Authorization: Bearer tvly-YOUR_API_KEY` (T2; `securitySchemes.bearerAuth` in T1).
- Optional tracking headers `X-Project-ID`, `X-Session-Id`, `X-Human-Id` (T2).
- A keyless mode exists: header `X-Tavily-Access-Mode: keyless`, "free and rate-limited", numeric limits not stated
  (https://docs.tavily.com/documentation/keyless.md). Not evaluated further because #51 is about keyed Engines.

### Request (JSON body, only `query` required) (T1)
| Field | Notes |
|---|---|
| `query` | required |
| `include_domains` | array, max 300 |
| `exclude_domains` | array, max 150 |
| `include_domains_mode` | `restrict` (default) or `prefer`; sent without `include_domains` → 400 |
| `time_range` | `day`, `week`, `month`, `year` (or `d`, `w`, `m`, `y`) |
| `start_date`, `end_date` | `YYYY-MM-DD` |
| `topic` | `general` (default), `news`, `finance` |
| `max_results` | default 10, max 20 |
| `search_depth` | `basic` (default), `advanced`, `fast`, `ultra-fast`. `advanced` costs 2 credits, the rest 1 |
| `max_age_hours` | 1–720, 0 = live fetch, −1 = never live |
| `include_published_date` | per Sasmita use; T1 says `published_date` appears only when requested |
| Others | `include_answer`, `include_raw_content`, `include_images`, `country`, `language`, `exact_match`, `safe_search`, `include_usage`, `auto_parameters` (may escalate to `advanced`, 2 credits) |

Domain entries must be plain domains or subdomains. "Wildcards, regex, and URLs with a path... are not supported" (T7,
changelog August 2026).

### Response 200 (T1)
`query`, `answer` (only with `include_answer`), `images`, `results[]`, `response_time`, `usage` (`{"credits": n}`),
`request_id`. Each result: `title`, `url`, `content`, `score`, `raw_content` (if requested), `published_date`
(if requested), `favicon`, `images`, `id`.

### Error signals (T1 `responses`, T3)
| Status | Meaning in docs | Body |
|---|---|---|
| 400 | Bad request (invalid topic, `include_domains_mode` without domains, …) | `{"detail":{"error":"…"}}` |
| 401 | "Your API key is wrong or missing." | same |
| 422 | Validation failed | `{"detail":[{type,loc,msg,input,ctx}]}` |
| **429** | Too Many Requests (rate limit) | `{"detail":{"error":…}}`; `Retry-After` "when present, the number of seconds to wait" (T1 `components.headers.RetryAfter`, T3) |
| **432** | "Key limit or Plan Limit exceeded" ("This request exceeds your plan's set usage limit…") | same |
| **433** | "PayGo limit exceeded" | same |
| 434 | "Flex tier capacity exceeded". Only for `max_age_hours` on non-paying plans under heavy load; "retry shortly, or omit `max_age_hours`" (T3) | same |
| 500 | Internal Server Error | same |

### Limits
- Free ("Researcher") plan: 1,000 credits/month, no card, reset on the 1st of the month (T4, T5). Paid: Project 4,000/$30,
  Bootstrap 15,000/$100, Startup 38,000/$220, Growth 100,000/$500, PAYG $0.008/credit (T4).
- Rate limit: Researcher 100 RPM; PAYGO, Project, Bootstrap, Startup 1,000 RPM; Growth and Scale 1,500 RPM. Limits are per
  organization, shared by all keys (T3).
- Usage endpoint: 10 requests per 10 minutes (T3).

### Terms (T6, https://www.tavily.com/terms)
- "Customer Applications" may include "AI Tools" (§1.2). The licence covers "integration of the Services with Customer
  Applications via the Tavily API" for "internal business purposes" (§2). Using results inside an LLM agent is the
  intended integration.
- "Services" is defined to exclude "Output" (§1.7), so the §3.2 restrictions on reselling/distributing the Services do not
  directly bind Output. Output is "generated text, information, links or other materials" (§1.6).
- §3.2(xvi) bans automated decisions "without human oversight that have a significant adverse impact" in employment,
  healthcare, finance, legal, housing, insurance, social benefits. It covers Services and Output. Relevant if an agent
  feeds Tavily results into such decisions. A research tool is not one.
- Volume: more than 30,000,000 credits per 12 months triggers "additional charges and terms" (§4.1).
- **Not verified:** terms after §4.9 (Output ownership, any cache/storage limit), and the privacy policy's Data
  Retention section.

---

## 2. Exa

### Endpoint and auth
- `POST https://api.exa.ai/search` (E1). Auth is `x-api-key: $EXA_API_KEY` or `Authorization: Bearer $EXA_API_KEY`,
  both documented (E1 `securitySchemes`, E2 agent notes).

### Request (JSON) (E1 `SearchRequest`)
| Field | Notes |
|---|---|
| `query` | required |
| `type` | `auto` (default), `lite`, `deep-lite`, `deep`; `instant`, `fast`, `deep-reasoning` are legacy. `lite` accepts only a short list of fields, including both domain filters and both published-date filters, and rejects the rest |
| `numResults` | 1–100, default 10; `numResults` must be ≤ 100 when highlights are requested (E2 `INVALID_NUM_RESULTS`) |
| `includeDomains`, `excludeDomains` | arrays, max 1,200 each. Entry = hostname, hostname + path prefix, or `*.example.com`. "Use this parameter... instead of adding a `site:` operator" |
| `startPublishedDate`, `endPublishedDate` | ISO 8601 date-time |
| `startCrawlDate`, `endCrawlDate` | deprecated and ignored (E1, E6) |
| `category` | e.g. `people`, `company`, `publication`. `company`/`people` reject published-date filters; `people` also rejects `excludeDomains` (400) |
| `contents` | `text`, `highlights`, `summary`; `maxAgeHours` controls freshness |
| `moderation`, `userLocation` | optional |

### Response 200
Top level: `results[]`, `requestId`, `costDollars`, `searchTime`, `warnings`, `notices` (E1, E6). Result:
`title`, `url`, `publishedDate`, `author`, `id`, `image`, `favicon`, `text` (E1). A successful search can still carry
`warnings` and `notices`; `/search` has no `statuses` field (E2).

### Error signals (E2, E3)
Error body: `{"requestId": "…", "error": "message", "tag": "TAG"}`.

| Status | Tag | Meaning |
|---|---|---|
| 400 | `INVALID_REQUEST_BODY`, `INVALID_REQUEST`, `INVALID_NUM_RESULTS`, `NUM_RESULTS_EXCEEDED` | bad request |
| **401** | `INVALID_API_KEY` | key missing, empty, or invalid |
| **402** | `NO_MORE_CREDITS` | "The account has no remaining credits" |
| **402** | `API_KEY_BUDGET_EXCEEDED` | key's own spending budget reached |
| **402** | `TEAM_BUDGET_EXCEEDED` | team budget reached |
| 402 | `X402_PAYMENT_REQUIRED` | request carried no API key |
| 403 | `FEATURE_DISABLED`, `PROHIBITED_CONTENT`, `TEAM_BLOCKED`, `CONTENT_FILTER_ERROR` | plan lacks the feature, content policy, or team blocked. Not a "bad key" |
| **429** | `RATE_LIMIT_EXCEEDED` | "Your API key, team, or network exceeded its own rate limit". Wait for `Retry-After` "when present", otherwise back off exponentially |
| 500 | | unexpected; retry |
| **503** | `SERVICE_OVERLOADED` | Exa over capacity; "not processed and is not billed"; "independent of your request rate" |
| 504 | | processing deadline exceeded |

"The set of tags is open-ended" (E2). `Retry-After` is described in prose (E2, E3) and is not declared as a response
header in the OpenAPI spec (E1 contains no `Retry-After` string).

### Limits (E3)
- Starter (free): $10 of credits every month (resets on the 1st, no carry-over, first team only) plus a one-time $10
  onboarding bonus that does not expire. Developer: prepaid credits. Growth, Enterprise: custom.
- QPS: `/search` 10 (Starter), 25 (Developer), 50 (Growth); `/search` with `deep-lite`, `deep`, `deep-reasoning` 5 / 12 / 25.
  Limits are per team across all keys. Exceeding returns 429.
- Search price $4–$7 per 1,000 requests (E4).

### Terms (E5, 8-page PDF, text extracted locally)
- §1.1: a "non-exclusive, non-transferable, non-sublicensable, worldwide, revocable" licence to use the APIs "for the
  limited purposes set forth in the documentation". Exa may "terminate your right to use the API at any time".
- §1.2(a) defines "Output" as the AI-generated responses and search results.
- §1.2(c): you grant Exa a perpetual licence to cache and use your User Input and Output "to provide, develop and
  improve" its services. Your queries are not private from Exa under the free/standard terms. (ZDR is a Growth feature, E3.)
- Restrictions (§ "restrictions" list): no copying, distributing, or creating derivative works from "any information
  contained on, or obtained from or through, the Services" without written permission (a); no reselling the Services (e);
  no using the Services "(including Output) to develop any competitive product or service" (f); no scrapers or automation
  that "mines… extracts, copy or collect information or data from or through the Services" (j).
- **Reading:** no clause mentions LLMs or agents as a consumer of results, so using results in an agent is not
  forbidden by name. Clause (a) is broad enough that persistent storage or redistribution of results needs Exa's written
  permission. This is an interpretation, not a quoted term. Flag for review before caching results beyond a session.
- **Not verified:** whether a separate enterprise or API licence overrides these terms; the PDF is the only terms
  document found. Terms may change ("updated Terms will be effective as of the time of posting").

---

## 3. Parallel

### Endpoint and auth
- GA: `POST https://api.parallel.ai/v1/search` (P1). Beta `POST /v1beta/search` is for existing integrations only
  (https://docs.parallel.ai/llms.txt, P8). No beta header was found.
- Auth: `x-api-key: <key>` (`securitySchemes.ApiKeyAuth`, P1; P9). OAuth tokens can be sent as
  `Authorization: Bearer` (https://docs.parallel.ai/integrations/oauth-provider.md). Static keys are documented only with
  `x-api-key`.

### Request (JSON; `additionalProperties: false`) (P1)
| Field | Notes |
|---|---|
| `search_queries` | **required**; "3-6 words each", provide 2–3. Sending only `objective` → 422 (P9) |
| `objective` | natural-language goal. Do not duplicate the query into both (P9) |
| `mode` | `turbo`, `fast`, `basic`, `advanced` (default `advanced`) |
| `max_chars_total` | cap on total excerpt characters |
| `advanced_settings.max_results` | default 10; public modes cap at 20 with a warning |
| `advanced_settings.source_policy.include_domains` | "Only matching sources are returned" (P2) |
| `advanced_settings.source_policy.exclude_domains` | "Also applies inside `include_domains`" (P2) |
| `advanced_settings.source_policy.after_date` | `YYYY-MM-DD`; "published on or after this date" (P2) |
| `advanced_settings.fetch_policy` | `max_age_seconds` (min 600), `timeout_seconds`, `disable_cache_fallback`, `as_of` (sales-gated) |
| `advanced_settings.location` | ISO 3166-1 alpha-2 |
| `session_id`, `client_model` | optional |

Domain rules (P2): apex domain includes subdomains; `*.example.com` matches subdomains only; path prefixes are not
supported in `turbo`; include + exclude limited to 200 entries combined. `max_results`, `source_policy`, and
`fetch_policy` at the top level → 422 (P3). Unknown `source_policy` keys → 422 since 2026-11-23 (P8).

### Response 200 (P1)
`search_id`, `results[]` (`url`, `title`, `publish_date`, `excerpts[]`), `warnings[]`, `usage[]`, `session_id`. There is
no relevance score and no per-result id.

### Error signals (P3)
| Status | Docs meaning | Retry |
|---|---|---|
| **401** | "Invalid or missing credentials" | no |
| **402** | "Insufficient credit in account" | no |
| 403 | "Invalid processor in request" (a Task API term; Search has no processor) | no |
| 408 | synchronous request timed out | yes |
| 422 | request validation failed | no |
| **429** | "Rate limited or quota exceeded", rolling 60-second window | yes |
| 500, 502, 503 | server, upstream, temporarily unavailable | yes, backoff |

Body shapes **differ between documents**: P3 shows `{"error":{"message":"…","detail":{…}}}`; the Search OpenAPI examples
(P1) show `{"code":16,"message":"Invalid API key (C.1)"}` for 401 and `{"type":"error","error":{"ref_id":"…","message":"…"}}`
for 422. A parser must tolerate all three.

`Retry-After`: **not documented** by Parallel. P3 says only "per-minute rate limits over a rolling one-minute window".

### Limits
- Build (pay-as-you-go): "$5 free monthly with a card on file, plus up to $80 at signup"; "up to 5,000 free requests per
  month" (P6). The P6 FAQ says "every account gets a recurring free monthly allowance of $5", which conflicts on the card
  requirement. The hosted MCP "Launch" tier is free with "variable limits" and is not the REST API (P6).
- Search rate limit: 600 requests/minute (Build), 3,000 (Scale). Each `POST /v1/search` counts (P4).
- Price: `turbo`/`fast` $1 per 1,000 requests; `basic`/`advanced` $5 per 1,000; results beyond 10 cost $1 per 1,000 (P5).
  The default `advanced` mode is the $5 tier.

### Terms (P7, Customer Terms and Conditions; P6 says self-serve plans are governed by them)
- §2(b): grants the right to "integrate the Services into the Customer Applications" and to "incorporate Customer Output…
  into materials that Customer provides to its End Customers". Agent use of results is allowed.
- §2(b)(i): output from one query is "primarily for the use of one End Customer only, and shall not be copied, cached,
  stored, or made available to other End Customers or other third parties".
- §2(b)(ii): no copying, caching or storing "any significant portion of any Customer Output to create the AI and Data
  Selling Services".
- §2(c)(vi): no using the Services or output "to create synthetic training data to develop or train a language model", or
  to "create databases, data brokerage, data selling/reselling businesses".
- §2(c)(iv): no resale or redistribution of output except as §2(b) allows.
- §4(b): Parallel may use Customer IP (including queries) "to train and improve" its models. Zero data retention is not
  default; Scale offers "Hybrid ZDR" by signed agreement (P6).
- **Not verified:** the sections of P7 after §6 (refund, term, termination).

---

## 4. TinyFish

### Endpoint and auth
- `GET https://api.search.tinyfish.ai`, all parameters in the query string; no POST variant (F1, F2).
- Auth: `X-API-Key` header (`securitySchemes.ApiKeyAuth`, F2). "All REST API requests require an API key passed in the
  `X-API-Key` header", and the name is case-sensitive (F5).

### Request (query string) (F1, F2)
| Param | Notes |
|---|---|
| `query` | required, max 2,000 chars. `site:` operators still work, but prefer the domain params |
| `include_domains`, `exclude_domains` | **comma-separated**; combined max 1,000 chars |
| `recency_minutes` | integer 1–5,256,000 |
| `after_date`, `before_date` | `YYYY-MM-DD`; cannot combine with `recency_minutes`; not for `research_paper` |
| `domain_type` | `web` (default), `news`, `research_paper` |
| `pub_year_min`, `pub_year_max` | `research_paper` only |
| `location`, `language` | country / language codes; default `US` / `en` when both omitted |
| `page` | 0–10, 0-based. Larger → 400 (F6) |
| `purpose` | optional intent string, max 2,000 chars |
| `include_thumbnail`, `fetch` | in the spec only |

No result-count parameter exists. The number of results per page is not documented.

### Response 200 (F1, F2, F6)
`query`, `results[]`, `total_results`, `page`, optional `request_id`. Result: `position`, `site_name`, `title`,
`snippet`, `url`; optional `date`, `publisher`, `authors`, `venue`, `year`, `cited_by_count`, `pdf_url`, `thumbnail_url`,
`fetch`, `fetch_error`. `total_results` "is the number of results returned for the page you requested, not the number of
matches overall." Neighbouring pages can share a result, so de-duplicate by `url` (F6). Response header `X-Request-ID` (F3).

### Error signals (F3, F4)
Body: `{"error":{"code","message","details"?},"request_id"?}`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `INVALID_INPUT` | bad parameter; `details` is a Zod-style array. Invalid requests **still count toward** a 60/min invalid+usage limit (F3) |
| **401** | `MISSING_API_KEY`, `INVALID_API_KEY`, `UNAUTHORIZED` | bad, revoked, or missing key |
| **402** | `INSUFFICIENT_CREDITS` | wallet account: "Daily free Search allowance used and your wallet balance is empty" |
| 403 | `FORBIDDEN` | auth succeeded but the account lacks an entitlement, **or has no remaining credits on legacy credit accounts** |
| **429** | `RATE_LIMIT_EXCEEDED` | per-minute limit: `details` has `limit`, `unit`, `window_seconds: 60`, `upgrade_url`; has `Retry-After` and `X-RateLimit-*` |
| **429** | `RATE_LIMIT_EXCEEDED`, `details.reason: "free_allowance_exhausted"`, `window_seconds: 86400` | daily free allowance used with wallet spending disabled. "Do not retry this case with short backoff." **No `Retry-After`** |
| 429 | `RATE_LIMIT_EXCEEDED`, no `details` | upstream provider throttled; "Treat a missing `details` as 'retry, do not upsell'" |
| 500 | `INTERNAL_ERROR` | server error |
| **502/503/504** | `BACKEND_UNAVAILABLE` | retry with backoff, honouring `Retry-After` when present. Search/Fetch return 503 when a backing store is down |

`FREE_ALLOWANCE_EXHAUSTED` (HTTP 402) exists but is for "other metered products". "Search and Fetch use
`429 RATE_LIMIT_EXCEEDED` for this case instead" (F3). Rate-limit headers: `Retry-After` (Search, Fetch per-minute),
`X-RateLimit-Limit`, `-Remaining`, `-Reset` (per-minute only).

### Limits (F4)
- Hobby (free): "Search is free on the Hobby plan, up to 12,000 requests per day; the allowance resets at 00:00 UTC."
  30 requests/minute. Builder: 150 requests/minute at "$0.005 per query".
- **Conflicts inside TinyFish's own docs:** F7 shows "30 requests / min, 500 requests / hour" and "$0.00 per request" with
  "No plans, no minimums". F4 has no hourly limit and names Hobby/Builder plans. Treat 30/min as the number to design for;
  the hourly cap is unconfirmed.
- Search concurrency limits are not published.

### Terms (F8, https://www.tinyfish.ai/terms)
- Licence is "solely for your internal business purposes". No sublicensing or resale.
- Restriction (a): no "store, copy, modify, distribute, or resell any information or material available on the Services
  ('Site Content') or compile or collect any Site Content as part of a database".
- Restriction (b): no scraping or "automated means to access the Services other than through the programmatic interfaces
  Tiny Fish provides". The Search API is such an interface, so agent calls are permitted.
- Restriction (h): no using "the Services or any Outputs" to train a competing product, "including by training or
  fine-tuning any machine-learning model for such a purpose".
- Outputs: "Tiny Fish assigns those rights to you" to the extent it has any.
- Customer Data licence lets TinyFish "train, fine-tune, evaluate, and improve" its models. The terms do not say whether
  query strings are Customer Data.
- **Reading:** nothing forbids feeding results to an LLM. Whether search snippets from third-party URLs count as "Site
  Content" (and so cannot be cached) is not stated. Treat persistent caching as unauthorised until TinyFish says
  otherwise (info@tinyfish.ai).
- **Not verified:** the end of the terms, including "Third-Party Materials" and dispute resolution.

---

## Quota vs rate-limit: how to tell them apart

| Engine | Quota reached (stop until reset or top-up) | Rate limited (retry shortly) | Distinguishing signal |
|---|---|---|---|
| Tavily | 432, 433 | 429 | status alone |
| Exa | 402 (`NO_MORE_CREDITS`, `*_BUDGET_EXCEEDED`) | 429 (`RATE_LIMIT_EXCEEDED`) | status alone |
| Parallel | 402 (documented as insufficient credit); 429 also "quota exceeded" | 429 | **ambiguous**: both can be 429, no `Retry-After`, no tag |
| TinyFish | 402 `INSUFFICIENT_CREDITS`; 429 with `details.reason == "free_allowance_exhausted"` | 429 with `Retry-After` and `details.window_seconds == 60` | needs body `error.details.reason` or absence of `Retry-After` |

Implications for the Engine layer: a status-only classifier is exact for Tavily and Exa. For TinyFish it needs one body
field. For Parallel it can only guess; a sensible default is "treat 429 as rate limited with a short cooldown, treat 402
as quota".

## Disagreements with Sasmita

Sasmita's `statusKind` maps 401/403 → auth; 402, 429, 432, 433, 434 → quota; 400, 404, 405, 422, 501 → unsupported;
408, 425, ≥500 → transient. It forwards `Retry-After` (seconds or HTTP date) into `ProviderError.RetryAfter`.

| # | Sasmita | Official docs | Effect |
|---|---|---|---|
| 1 | 403 → auth | Exa 403 is `FEATURE_DISABLED`, `PROHIBITED_CONTENT`, `TEAM_BLOCKED` (E2); TinyFish 403 `FORBIDDEN` includes "no remaining credits" on legacy accounts (F3) | a 403 is not always a bad key; for TinyFish it can be quota |
| 2 | 429 → quota | 429 is a rate limit for Tavily, Exa, and TinyFish per-minute. Quota is 432/433 (Tavily), 402 (Exa). Only Parallel and TinyFish-daily use 429 for quota | a transient burst may disable an Engine as "quota exhausted" |
| 3 | 434 → quota | 434 is a flex-tier capacity refusal tied to `max_age_hours`; "retry shortly, or omit `max_age_hours`" (T3) | harmless while Sasmita never sets `max_age_hours` |
| 4 | TinyFish: repeats `include_domains` per domain (`params.Add`) | docs specify comma-separated (F1) | possible silent mis-filter. Unverified without a live call |
| 5 | TinyFish 402 not distinguished from other quota; daily 429 has no `Retry-After` | see above | `RetryAfter` will be 0 for the daily case, so a cooldown must come from a default or UTC midnight |
| 6 | Parallel: sends no domain or date filters | native via `advanced_settings.source_policy` (P1, P2) | Sasmita leaves capability unused |
| 7 | Parallel: duplicates `q.Text` into `search_queries` and `objective` | P9 says not to copy the question into both; keywords should be 3–6 words | affects result quality, not correctness |
| 8 | Tavily: always sends `time_range` (empty string when no recency) | enum values only (T1) | an empty string may be rejected with 400/422. Unverified without a live call |
| 9 | Exa: sends `Authorization: Bearer` | both `Authorization: Bearer` and `x-api-key` are documented (E1, E2) | agrees |
| 10 | Exa: `type: "lite"` with `contents.highlights` | `lite` accepts `contents.highlights` and both domain filters (E1) | agrees |
| 11 | Sasmita's Exa MCP path (`mcp.exa.ai/mcp`, `ai.exa/rateLimited`) | not covered here; keyless MCP is out of scope for #51 | not compared |

## Native filter support

| Engine | Domain include | Domain exclude | Recency |
|---|---|---|---|
| Tavily | `include_domains` (≤300), `include_domains_mode` | `exclude_domains` (≤150) | `time_range` enum, `start_date`/`end_date` |
| Exa | `includeDomains` (≤1,200, supports `*.` and path prefix) | `excludeDomains` (≤1,200; not with `category: people`) | `startPublishedDate`/`endPublishedDate` (not with `category: company`/`people`) |
| Parallel | `source_policy.include_domains` | `source_policy.exclude_domains` | `source_policy.after_date` (no upper bound field) |
| TinyFish | `include_domains` (comma-separated) | `exclude_domains` (comma-separated) | `recency_minutes` or `after_date`/`before_date` (mutually exclusive) |

All four have native domain include and exclude and a native lower date bound. Only Tavily has coarse enum windows
(`day` … `year`). Exa, Parallel, and Tavily take an absolute date, so a relative window must be converted by the caller.
TinyFish takes minutes directly.

## What I could not verify

- **Every response shape, header, and error body is read from docs, not observed.** No live calls were made, by design.
- **Tavily:** terms after §4.9 (Output ownership, storage limits); the privacy policy's Data Retention section; which of 432
  or 433 a free-plan key receives when its 1,000 credits run out (docs say only "requests will stop", T5; mapping to 432 is
  an inference); whether 502/503/504 occur. The `error-codes` page at `/documentation/api-reference/error-codes` returned
  404.
- **Exa:** `Retry-After` is documented in prose only, not in the spec; exact response shape of `highlights` and `summary`
  items; whether any terms besides the PDF apply. Exa's pricing page and docs were not checked for changes after 2026-12-09.
- **Parallel:** whether Search returns 402 at all (P3's 402 section is written for Task API reservations); any
  `Retry-After` on 429; the 403 and 5xx bodies for Search; numeric limits for the free MCP tier; whether "5,000 free
  requests" equals $5 at $1 per 1,000 (my arithmetic, not stated); beta header; the Beta request shape (the changelog
  example and the migration guide disagree); P7 sections after §6.
- **TinyFish:** results per page; Search concurrency; the hourly limit on F7; accepted `location`/`language` value lists;
  how F2 describes its 503 (that part of the spec was truncated in my read); the end of F8.
- **Terms interpretation** (Exa, TinyFish storage and caching) is a reading of the quoted text, not legal advice.
- **Sasmita comparison** is of one snapshot of `providers.go`/`websearch.go` and was not run.
