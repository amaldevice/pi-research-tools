# alphaXiv integration — research findings

Ticket: [amaldevice/pi-research-tools#6 — "Integrasi alphaXiv"](https://github.com/amaldevice/pi-research-tools/issues/6)

Researched: 2026-11-21. Sources are primary only — the installed package and the upstream repo.

**Source abbreviations used throughout**

| Ref | Path / URL |
|---|---|
| `PKG/` | `~/.pi/agent/npm/node_modules/@companion-ai/feynman/node_modules/@companion-ai/alpha-hub/` (installed copy, **v0.1.4**) |
| `REPO` | https://github.com/Companion-Inc/alpha-hub (clone of `main`, **v0.1.7**) |
| `NPM` | https://registry.npmjs.org/@companion-ai/alpha-hub |

**Version note that matters for everything below.** The installed copy (`PKG/package.json` → `"version": "0.1.4"`) is three releases behind `REPO` (`cli/package.json` → `"version": "0.1.7"`). Several capabilities documented in the repo README do **not exist** in 0.1.4 — each such case is flagged inline. Where this document describes behaviour, it describes 0.1.4 unless labelled otherwise.

---

## 1. API surface

### What `@companion-ai/alpha-hub/lib` exports

`PKG/src/lib/index.d.ts` is the declared surface; `PKG/src/lib/index.js` is the implementation. Both were read, plus a runtime enumeration of the actual module namespace.

Entry point wiring: `PKG/package.json` → `"exports": { "./lib": { "types": "./src/lib/index.d.ts", "default": "./src/lib/index.js" } }`.

**Runtime exports of `@companion-ai/alpha-hub/lib`** (24 names, verified by importing the module and listing keys):

```
agenticSearch  annotatePaper  askPaper  clearAnnotation  clearPaperAnnotation
disconnect  getPaper  getPaperAnnotation  getUserName  isLoggedIn
listAnnotations  listPaperAnnotations  login  logout  normalizePaperId
parsePaperSearchResults  readAnnotation  readGithubRepo  readPaperCode
searchAll  searchByEmbedding  searchByKeyword  searchPapers  writeAnnotation
```

| Function | Signature (`index.d.ts` / `index.js`) | Returns |
|---|---|---|
| `searchPapers` | `(query: string, mode?: "semantic" \| "keyword" \| "both" \| "agentic" \| "all" \| string, options?: { includeRaw?: boolean })` | `{ query, mode, results, raw? }`; for `both`/`all`, `{ query, mode, semantic, keyword, agentic }` (`PKG/src/lib/index.js`, `normalizeSearchPayload`) |
| `parsePaperSearchResults` | `(text: unknown, options?: { includeRaw?: boolean })` | `{ results: Result[], raw? }`; regex parser for alphaXiv's text output (`PKG/src/lib/index.js`) |
| `searchByEmbedding` | `(query: string)` | raw `discover_papers` payload at `difficulty: 1` (`PKG/src/lib/alphaxiv.js`) |
| `searchByKeyword` | `(query: string)` | identical to `searchByEmbedding` — same tool, same difficulty (`PKG/src/lib/alphaxiv.js`) |
| `agenticSearch` | `(query: string)` | raw `discover_papers` payload at `difficulty: 3` (`PKG/src/lib/alphaxiv.js`) |
| `searchAll` | `(query: string)` | `{ semantic, keyword, agentic }`, two parallel MCP calls (`PKG/src/lib/alphaxiv.js`) |
| `getPaper` | `(identifier: string, options?: { fullText?: boolean })` | `{ paperId, url, alphaXivUrl, content, annotation }` — `content` is the MCP `get_paper_content` result (alphaXiv's AI report) (`PKG/src/lib/index.js`) |
| `askPaper` | `(identifier: string, question: string)` | `{ paperId, url, alphaXivUrl, question, answer }` via MCP `answer_pdf_queries` (`PKG/src/lib/index.js`) |
| `readPaperCode` | `(githubUrl: string, path?: string)` | MCP `read_files_from_github_repository` result (`PKG/src/lib/index.js`) |
| `readGithubRepo` | `(githubUrl: string, path = '/')` | same as above, raw — **exported at runtime but absent from `index.d.ts`** |
| `annotatePaper` | `(identifier: string, note: string)` | `{ status: 'saved', annotation }` |
| `getPaperAnnotation` | `(identifier: string)` | `{ status: 'found' \| 'no_annotation', annotation?, paperId? }` |
| `clearPaperAnnotation` | `(identifier: string)` | `{ status: 'cleared' \| 'not_found', paperId }` |
| `listPaperAnnotations` | `()` | `{ total: number, annotations: [] }` |
| `readAnnotation` / `writeAnnotation` / `clearAnnotation` / `listAnnotations` | `(id: string [, note: string])` | local JSON files under `~/.ahub/annotations/` (`PKG/src/lib/annotations.js`) |
| `normalizePaperId` | `(input: string)` | arXiv id extracted from abs/pdf/alphaxiv URLs, else input (`PKG/src/lib/papers.js`) |
| `login` | `()` | `{ tokens, userInfo }` — interactive OAuth (`PKG/src/lib/auth.js`) |
| `logout` | `()` | writes `{}` to `~/.ahub/auth.json` |
| `isLoggedIn` | `()` | `boolean` — **local presence of a token only**, no server check (`PKG/src/lib/auth.js`) |
| `getUserName` | `()` | `string \| null` from stored `auth.json` |
| `disconnect` | `()` | closes the singleton MCP client (`PKG/src/lib/alphaxiv.js`) |

### Type-surface caveats (matter for this TS repo)

- **Everything returns `unknown`.** Every declared return in `PKG/src/lib/index.d.ts` is typed `unknown` (e.g. `searchAll(query: string): Promise<unknown>`), so TS consumers get no usable types for the payloads. `searchPapers` also returns `Promise<unknown>` despite having a stable runtime shape.
- **`./lib/alphaxiv` ships no types.** `PKG/package.json` maps `"./lib/alphaxiv": "./src/lib/alphaxiv.js"` with no `types` condition; there is no `alphaxiv.d.ts` in the package (`PKG/src/lib/` contains only `auth.d.ts` and `index.d.ts`).
- **Docs claim more than 0.1.4 has.** `REPO/README.md` lists `verifyLogin` and `isArxivId` as exports; neither exists in 0.1.4 (`rg verifyLogin|isArxivId` over `PKG/` → no match). Both exist on `main`: `REPO/cli/src/lib/auth.js` (`export async function verifyLogin()`) and `REPO/cli/src/lib/papers.js` (`export function isArxivId(id)`).
- **The parse layer is regex-over-text.** `searchPapers` does not receive JSON from alphaXiv's search tool — it parses `N. [ID=...] **Title** ... Published ...` text lines (`PKG/src/lib/index.js`, `newFormatLine`). `REPO` commit `2341ecc fix: parse live discovery source links and vote/view metrics` is the upstream confirming this format drifts.

---

## 2. Auth

**Yes — a login is required for everything except the REST search fallback.** The MCP endpoint rejects unauthenticated requests:

```
$ curl -s -i -X POST https://api.alphaxiv.org/mcp/v1 -d '{"jsonrpc":"2.0","id":1,"method":"initialize",...}'
HTTP/2 401
www-authenticate: Bearer realm="mcp",
  resource_metadata="https://api.alphaxiv.org/.well-known/oauth-protected-resource/mcp/v1",
  authorization_uri="https://api.alphaxiv.org/auth", scope="email profile"
```

(`tools/list` unauthenticated also returns `401`.)

### Flow (`PKG/src/lib/auth.js`)

1. `REGISTER_ENDPOINT = https://api.alphaxiv.org/auth/oauth2/register` — dynamic client registration, `token_endpoint_auth_method: 'none'`, `client_name: 'Alpha Hub CLI'` (`registerClient()`).
2. PKCE `S256`, verifier = 32 random bytes base64url (`generatePKCE()`).
3. `AUTH_ENDPOINT = https://api.alphaxiv.org/auth/oauth2/authorize` with `scope=openid profile email offline_access`, `state` = 16 random bytes.
4. Loopback listener on **`http://127.0.0.1:9876/callback`** (`CALLBACK_PORT = 9876`, `REDIRECT_URI`), state compared, **120 s timeout** (`waitForCallback`).
5. `TOKEN_ENDPOINT = https://api.alphaxiv.org/auth/oauth2/token` (authorization_code + `code_verifier`).
6. `USERINFO_ENDPOINT = https://api.alphaxiv.org/auth/oauth2/userinfo` for `sub`/`name`/`email`.

### Where the credential is stored

`~/.ahub/auth.json` — plain JSON, written by `saveAuth()` via `writeFileSync` with **no `mode` option** (`PKG/src/lib/auth.js`). Observed on this machine: `-rw-r--r--` (world-readable), which contradicts `REPO/README.md`'s claim that tokens are "stored in `~/.ahub/auth.json` (readable only by you)". Fields: `client_id`, `access_token`, `refresh_token`, `expires_at`, `user_id`, `user_name`, `user_email`.

Token refresh is automatic: `getValidToken()` refreshes when `Date.now() > expires_at - 60000`; `callTool()` retries once after `refreshAccessToken()` on a 401 (`PKG/src/lib/alphaxiv.js`).

### Does it work unattended?

- **After one interactive login: yes.** `offline_access` is requested, the refresh token is persisted, and refresh + 401-retry are automatic (`PKG/src/lib/auth.js`, `PKG/src/lib/alphaxiv.js`).
- **First-time login on 0.1.4: no.** `login()` shells out to `open`/`xdg-open`/`wslview`/`cmd start` (`openBrowser()`) and only completes if a browser on the same host hits `127.0.0.1:9876`. There is **no headless/paste path**: `rg "paste|stdin|readline"` over `PKG/src` finds nothing, and the OAuth state check rejects foreign callbacks. In a headless agent/CI environment 0.1.4 login fails after the 120 s timeout and requires port 9876 on loopback.
- **0.1.5+ fixes exactly this.** `REPO/cli/src/lib/auth.js` imports `node:readline`, prints a pasted-URL hint for cross-machine browsers (5-minute window per `REPO/README.md`), and `REPO` commit `a004adb fix: headless login, WSL browser, parallel search hang; fold Feynman patches (0.1.5)` is the change that landed it.
- **No env-var or config-file credential path** in either version: the only `process.env` reads in `PKG/src` are WSL detection (`PKG/src/lib/auth.js`). A token cannot be injected by an `ALPHAXIV_TOKEN`-style variable.

---

## 3. HTTP endpoints actually hit

Only **two** HTTP surfaces appear in `PKG/src/lib/alphaxiv.js`:

| Endpoint | Auth | Verified behaviour |
|---|---|---|
| `https://api.alphaxiv.org/mcp/v1` (Streamable HTTP MCP, `ALPHAXIV_MCP_URL`) | **Required** — `Authorization: Bearer <token>` in `requestInit.headers` | `401` + `www-authenticate: Bearer realm="mcp"` without a token |
| `https://api.alphaxiv.org/search/v2/paper/fast?q=…&includePrivate=false` (`searchRestFast`) | **None** — `Authorization` header sent only if a token happens to exist | `200 application/json` keyless; returns `[{link, paperId, title, snippet}, …]` |

Plus the four OAuth endpoints listed in §2 (`/auth/oauth2/{register,authorize,token,userinfo}`), all under `https://api.alphaxiv.org/auth`.

**Public and keyless?** Only partially:
- The REST search endpoint *is* keyless and public (verified `200` with no credentials) — but it is **not documented anywhere**; it is used only as a fallback when the MCP server reports `Tool discover_papers not found` (`discoverPapers()` → `searchRestFast()`), and `api.alphaxiv.org/openapi.json` and `/docs` both return `404`, so there is no published spec.
- Every other capability is MCP-only and Bearer-gated. No keyless REST equivalent to `get_paper_content` / `answer_pdf_queries` / `read_files_from_github_repository` is referenced anywhere in the package.

**MCP tools called** (`PKG/src/lib/alphaxiv.js`): `discover_papers` (args `{keywords: string[], question, difficulty}`), `get_paper_content` (`{url, fullText?}`), `answer_pdf_queries` (`{paper, queries: [q]}`), `read_files_from_github_repository` (`{githubUrl, path}`). Upstream confirms the legacy `embedding_similarity_search` / `full_text_papers_search` / `agentic_paper_retrieval` tools were removed and folded into `discover_papers` (`PKG/src/lib/alphaxiv.js` comment block; `REPO/README.md` §Paper Search).

Client behaviour worth knowing: a module-level singleton client (`_client`), 3 retry attempts on SSE/`terminated`-class transport errors, 10 s log de-duplication on stderr (`PKG/src/lib/alphaxiv.js`).

---

## 4. Rate limits and license

**License: MIT.**
- `PKG/package.json` → `"license": "MIT"`; `PKG/LICENSE` is the MIT text.
- `NPM` registry metadata → `license: "MIT"`; `REPO/README.md` → "License: MIT", linking `cli/LICENSE` (the only LICENSE file in the repo — there is none at the repo root).

**Rate limits: none documented.**
- No rate-limit, quota, 429 or retry guidance in `REPO/README.md`, `REPO/cli/README.md`, `PKG/README.md`, or `PKG/package.json`. `rg -ni "rate.?limit|429|quota"` over `REPO` matches only the `express-rate-limit` dependency and a test status-code list (`REPO/tests/package-migration.test.mjs`).
- Observed server-side headers on `api.alphaxiv.org` (both the 401 MCP response and the 200 REST response), which are the only concrete numbers in existence:

  ```
  ratelimit: limit=1500000, remaining=1499996, reset=3589
  ratelimit-policy: 1500000;w=3600
  ```

  i.e. a 1,500,000-requests-per-3600 s window, scope unstated. Treat as an implementation detail of alphaXiv, not a contract.
- Also undocumented but relevant to load: `searchAll` / `--mode all` issues **two** MCP calls per search; `--mode both` issues one and aliases the result (`PKG/src/lib/index.js`).

---

## 5. Recommendation

**Do not take `@companion-ai/alpha-hub` as a dependency for search.** Add an `alphaxiv` provider that calls `https://api.alphaxiv.org/search/v2/paper/fast` with plain `fetch`, matching the existing `src/providers/*.ts` pattern. Only reach for the package if the ticket genuinely wants alphaXiv's *auth-gated* MCP products (AI paper reports, paper Q&A, repo reading) — and if so, pin `>=0.1.7`, not anything the Feynman install pins.

### The numbers

| Measure | Value | Source |
|---|---|---|
| Published package (compressed / unpacked / files) | 14.0 KB / 108 KB / 22 files | `npm pack @companion-ai/alpha-hub@0.1.4` |
| Installed tree incl. transitive deps | **27 MB, 99 packages, 3 684 files** | `npm install` in a scratch dir (`du -sh`, `npm ls --all --parseable`, `find -type f`) |
| Largest transitives | `zod` 8.1 MB, `@modelcontextprotocol/sdk` 6.1 MB, `hono` 2.8 MB, `ajv` 2.3 MB, `express` 5.3.0 | same |
| Direct deps | `@modelcontextprotocol/sdk ^1.30.0`, `chalk ^6`, `commander ^15`, `zod ^4.5.4` | `PKG/package.json` |
| Node requirement | `engines.node >= 22.22.0` | `PKG/package.json` |
| This repo today | 0 runtime deps, 3 peer deps, 1 dev dep; largest provider is 152 lines | `package.json`, `wc -l src/providers/*.ts` |

`express` and `express-rate-limit` arrive because the MCP SDK ships HTTP **server** transports (`npm ls express` → `@companion-ai/alpha-hub@0.1.4 → @modelcontextprotocol/sdk@1.32.2 → express@5.3.0`); as an MCP *client* we pay for server code we never run. That is a 27 MB, 100-package addition for what this repo currently does with zero dependencies.

### Why the package does not earn that

1. **It buys nothing for search.** `searchPapers` is a wrapper over the same data reachable keyless from `search/v2/paper/fast`; the wrapper's value-add is the text→JSON parser (`PKG/src/lib/index.js`), which is regex over an undocumented alphaXiv text format and has needed repeated fixes upstream (`REPO` commit `2341ecc`, `270eaa1 Improve alphaXiv client outputs and exports`). A direct REST call returns **structured JSON already** (`[{link, paperId, title, snippet}]`, verified) — the parser exists to undo a problem we would not have.
2. **It is unstable by its own admission and by its own history.**
   - Self-described "Unofficial alphaXiv-powered CLI and library for research agents" (`PKG/package.json` `description`, `PKG/README.md` line 1).
   - 8 releases in under 7 months: `0.1.0` 2026-03-20 → `0.1.7` 2026-10-12, with `0.1.4`/`0.1.5`/`0.1.6` all published on 2026-09-23 at 05:29, 08:18, 09:28 (`NPM` `time` field) — two patch releases within three hours.
   - `REPO` commit subjects are predominantly repairs: `fix: headless login, WSL browser, parallel search hang`, `fix: ignore foreign OAuth callbacks, single-flight token refresh, no lost logout, atomic auth.json`, `fix: refresh and retry once on alphaXiv "Invalid Authorization"`, `Harden alphaXiv transport retries and logging`.
   - It tracks a **moving third-party API**, not a spec: alphaXiv deleted three MCP tools and the package rewrote its search path around `discover_papers` (`PKG/src/lib/alphaxiv.js` comment; `REPO/README.md`).
3. **The installed version is already stale and materially weaker.** 0.1.4 predates headless login, single-flight refresh, atomic `auth.json` writes, foreign-callback rejection, and `verifyLogin` (see §2). Anything depending on the Feynman-pinned copy inherits those gaps.
4. **The typed surface is unusable.** `Promise<unknown>` for every entry point, no types for `/lib/alphaxiv` (`PKG/src/lib/index.d.ts`, `PKG/package.json`). In a TS repo this is a cast-heavy wrapper, not a typed dependency.
5. **It breaks this repo's stated contract.** `README.md`: "All providers keyless — no API keys or config needed." An alpha-hub dependency drags in an OAuth browser login on first use and `~/.ahub` state — a config prerequisite the other five providers do not have.

### Where a dependency (or reimplementation) *is* justified

If #6 wants AI paper reports / paper Q&A / repo reading, there is no keyless path: those are MCP tools behind OAuth (§3). Three options, in preference order:

1. **Implement the OAuth-lite path in-repo** only for the MCP client we need — but note this is not small: PKCE + dynamic registration + loopback listener + token refresh + 401 retry is what `PKG/src/lib/auth.js` + `PKG/src/lib/alphaxiv.js` do in ~520 lines, and 0.1.6's fixes show how many edges there are. Honest cost, not a throwaway.
2. **Depend on `@companion-ai/alpha-hub@>=0.1.7`** (pinned, not `^`) and accept the 27 MB tree, if the report/Q&A features are genuinely on the roadmap. Justification: it is MIT, self-contained, and 0.1.7 has the headless login that an agent needs. Mitigate by importing only `/lib` and requiring Node ≥ 22.22.0.
3. **Shell out to the `alpha` CLI** if the features are occasional rather than core — zero dependency weight, at the cost of a runtime binary requirement and text output parsing.

For the *search* half of the ticket, none of these are worth it: a `src/providers/alphaxiv.ts` of roughly the size of `src/providers/openalex.ts` (84 lines), calling `GET https://api.alphaxiv.org/search/v2/paper/fast?q=<query>&includePrivate=false` and mapping `{link, paperId, title, snippet}` into this repo's `SearchResponse`, delivers the same papers, keeps the keyless promise, and adds zero dependencies.

**Caveat on that path:** the REST endpoint is undocumented and reachable only by reading `PKG/src/lib/alphaxiv.js`; if alphaXiv retires it, that provider breaks. That risk is not materially different from the package's own exposure — it falls back to the same endpoint.

---

## Reproduction notes

Every dynamic claim above is reproducible with:

```bash
# auth gating
curl -s -i -X POST https://api.alphaxiv.org/mcp/v1 \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'          # → 401 + www-authenticate

# keyless REST search
curl -s "https://api.alphaxiv.org/search/v2/paper/fast?q=gated%20attention&includePrivate=false"  # → 200 JSON

# footprint
npm pack @companion-ai/alpha-hub@0.1.4
npm install @companion-ai/alpha-hub@0.1.4   # then: du -sh node_modules; find node_modules -name package.json | wc -l
```
