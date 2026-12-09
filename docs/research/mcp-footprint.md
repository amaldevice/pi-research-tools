# Idle RAM and CPU of a resident stdio MCP server, with and without lazy dependencies

Ticket: [amaldevice/pi-research-tools#98](https://github.com/amaldevice/pi-research-tools/issues/98)
("Research: idle RAM and CPU of a Node stdio server, with and without lazy dependencies"), child of #95,
blocks #104.

Question: what does a resident stdio MCP server cost on this machine, and how much do lazy imports save?
The ticket asks for a method that can be rerun and a ceiling to propose. It does not ask for a decision, so
§6 lists options only.

Everything below was measured on 2026-12-09 on one machine (§2) with `scripts/measure-mcp-footprint.mjs`.
The repo's `package.json`, `package-lock.json` and `src/` were not modified. The SDK was installed in
`/tmp/mcp-footprint`, not in the repo. Section 7 lists what was not verified.

## 1. TL;DR

Node 24.16.0, median of 5 runs (min–max in §4). RSS is `ps -o rss=` 5 s after the first `tools/list`
answer. Idle CPU is the average over the following 10 s.

| Variant | Idle RSS | Idle CPU | Spawn → `tools/list` | RSS after first use of the 4 deps |
|---|---|---|---|---|
| a. bare `node` | 44.5 MiB | < 0.01 % | n/a (ready in 48 ms) | n/a |
| b. hand-rolled JSON-RPC loop | 44.8 MiB | < 0.01 % | 50 ms | n/a |
| c. `@modelcontextprotocol/sdk` server | 72.4 MiB | < 0.01 % | 132 ms | n/a |
| d. b + defuddle, linkedom, turndown, unpdf, eager | 86.5 MiB | < 0.01 % | 207 ms | 98.4 MiB |
| d. same, lazy (first use) | 44.8 MiB | < 0.01 % | 51 ms | 99.5 MiB |
| e. c + the 4 deps, eager (extension) | 98.6 MiB | < 0.01 % | 256 ms | 116.0 MiB |
| e. c + the 4 deps, lazy (extension) | 72.4 MiB | < 0.01 % | 123 ms | 115.0 MiB |

- A bare Node process holds about 44.5 MiB. The hand-rolled loop adds 0.3 MiB.
- The SDK adds about 27.6 MiB and about 80 ms to start-up over the hand-rolled loop.
- The four runtime deps add about 41.7 MiB and about 157 ms to start-up when imported eagerly. Imported
  lazily they add nothing until used.
- Lazy imports save RSS and start-up time only while the deps are unused. After the first call that uses
  them, eager and lazy are within 1.1 MiB of each other (98.4 vs 99.5 MiB, 116.0 vs 115.0 MiB). The deps are
  never unloaded.
- The first call pays for the lazy load: 217 ms (208–265) against 80 ms (78–89) when eager.
- Idle CPU is below measurement noise on Node 24 (≤ 0.01 % of one core). On Node 22.23.5 some runs showed
  0.8–1.4 % averaged over the 10 s window, from one burst of about 85 ms (§4.3).

## 2. Sources and method

| ID | Source |
|---|---|
| S1 | `scripts/measure-mcp-footprint.mjs` on this branch (the harness; its only network use is the first-time `npm install` of the SDK) |
| S2 | `@modelcontextprotocol/sdk@1.32.2` as installed from the npm registry (`server/mcp.js`, `server/stdio.js`) |
| S3 | `defuddle@0.19.13`, `linkedom@0.18.15`, `turndown@7.2.5`, `unpdf@3.0.0` from the repo's `node_modules` (the versions pinned in `package.json`) |
| S4 | `ps(1)` on macOS for RSS and CPU time, `process.memoryUsage()` and `process.cpuUsage()` inside the child |
| S5 | `node --trace-gc` for the Node 22 CPU burst in §4.3 |

Machine, as recorded by the script:

| | |
|---|---|
| Model | Mac17,5, Apple A18 Pro, 6 cores, 8 GiB RAM |
| OS | macOS 27.2 (Darwin 27.2.0) |
| Node | v24.16.0 (main run), v22.23.5 (cross-check, 3 runs, from `npm i node@22` in `/tmp/node22`) |
| Power | AC power, low power mode off |
| Background load | the machine was in normal use. 1-minute load average at start of the main run: 3.57 |
| Packages | `@modelcontextprotocol/sdk` 1.32.2, `zod` 4.6.7 (SDK dependency), `defuddle` 0.19.13, `linkedom` 0.18.15, `turndown` 7.2.5, `unpdf` 3.0.0 |

Variants. Each is a child `node` process the script writes to the work directory and spawns:

| ID | What the child does |
|---|---|
| a | Prints `READY`, then `setInterval(() => {}, 2 ** 30)`. No stdin handling. |
| b | Reads newline-delimited JSON-RPC from stdin, answers `initialize`, `tools/list` and `tools/call` on stdout. About 35 lines, no imports. |
| c | `McpServer` plus `StdioServerTransport` from the SDK, `zod` input schemas, `await server.connect(...)`. |
| d-eager | b, with `defuddle/node`, `linkedom`, `turndown` and `unpdf` as static imports at the top of the module. |
| d-lazy | b, with the same four loaded by `import()` inside the first `tools/call`. |
| e-sdk-eager, e-sdk-lazy | c with the same eager and lazy loading of the four deps. Not in the ticket's list; added because it is the combination a real server would use. |

b, c and the d/e variants all serve the same nine placeholder tools (`academic_search`, `paper_detail`,
`cite`, `snowball`, `alpha_search`, `hf_search`, `download_paper`, `fetch_page`, `search_web`), each with a
`query` string and an optional integer `limit`. The tool bodies are empty. The numbers therefore exclude the
repo's own `src/` code (`dist/cli.mjs` is 454,729 bytes unminified; its cost was not measured).

"Use" of the four deps is one `tools/call` that runs `Defuddle(parseHTML(html), url, { markdown: true })`
on a small HTML page, `new TurndownService().turndown(...)`, and `unpdf.getDocumentProxy` plus
`extractText` on a one-page hand-written PDF containing "Hello MCP". The call fails the run if the output
is wrong. A real page or PDF would use more memory than this sample.

Per run, for each variant, in this order:

1. Record `t0`, then `spawn(process.execPath, [child])` with piped stdio. Variant a is ready when it prints
   `READY`. The others are sent `initialize` (protocol version 2025-06-18) immediately. On its answer the
   harness sends `notifications/initialized` and `tools/list`. Times are measured from `t0` to the arrival
   of each answer in the harness. The harness checks that `tools/list` returns nine tools.
2. Wait 5 s (settle). Record `ps -o rss=,cputime= -p <pid>`, then send `SIGUSR2`, which makes the child
   write `process.memoryUsage()` and `process.cpuUsage()` to stderr. These are the idle RSS numbers.
3. Wait 10 s. Record `ps` and `SIGUSR2` stats again. Idle CPU is the `process.cpuUsage()` difference
   (user + system) divided by 10 s, as a percentage of one core. `ps` cputime has 10 ms resolution, so over
   10 s it can only report 0.0 % or multiples of 0.1 %; both are listed by the script.
4. For d and e variants only: send the `tools/call`, record its round-trip time ("first use"), then repeat
   steps 2 and 3 on the same process.
5. Close stdin, `SIGTERM`, wait for exit.

Runs are interleaved: one round runs every variant once, and the script does 5 rounds, so slow drift
(thermals, background load) is spread over all variants. The script prints the median and the min–max range
of each metric. The `SIGUSR2` probe itself costs about 0.4 ms of CPU per call (measured, §4.3), which is
about 0.004 % over a 10 s window.

## 3. Package facts

Only what the measurement depends on.

| Package | Version | Role in the variants |
|---|---|---|
| `@modelcontextprotocol/sdk` | 1.32.2 (npm `latest` on 2026-12-09, `engines.node >=18`) | `McpServer`, `StdioServerTransport`. Its `dependencies` include `zod`, `ajv`, `express`, `hono`, `jose` and others, from `npm view`. 91 top-level entries in the scratch `node_modules`. |
| `defuddle` | 0.19.13 | imported as `defuddle/node`, as `src/fetch/html-markdown.ts` does |
| `linkedom` | 0.18.15 | `parseHTML` |
| `turndown` | 7.2.5 | imported directly in d and e, to cover a runtime dep the repo lists |
| `unpdf` | 3.0.0 | `getDocumentProxy`, `extractText`, as `src/tools/fetch-page.ts` does |

The repo already imports defuddle, linkedom and unpdf lazily (`src/fetch/html-markdown.ts`,
`src/tools/fetch-page.ts`) and keeps all four external to `dist/cli.mjs` (`scripts/build-cli.mjs`,
ADR 0005). The eager variants here are the counterfactual, not the repo's current behavior.

## 4. Measurements

### 4.1 Idle RSS and CPU, before any use (Node 24.16.0, 5 runs, median (min–max))

| Variant | RSS, `ps` (MiB) | RSS, `process.memoryUsage()` (MiB) | `heapUsed` (MiB) | CPU, `process.cpuUsage()` (% of one core) |
|---|---|---|---|---|
| a. bare node | 44.5 (44.5–44.6) | 44.6 (44.5–44.7) | 4.1 (4.1–4.1) | 0.00 (0.00–0.01) |
| b. hand-rolled loop | 44.8 (44.8–45.0) | 44.8 (44.8–45.0) | 4.2 (4.2–4.2) | 0.00 (0.00–0.01) |
| c. SDK | 72.4 (72.1–72.5) | 72.4 (72.1–72.5) | 16.5 (16.5–16.5) | 0.01 (0.00–0.01) |
| d. b + 4 deps, eager | 86.5 (86.0–86.8) | 86.5 (86.0–86.8) | 14.4 (14.3–14.4) | 0.01 (0.00–0.01) |
| d. b + 4 deps, lazy | 44.8 (44.8–45.0) | 44.8 (44.8–45.0) | 4.2 (4.2–4.2) | 0.01 (0.00–0.01) |
| e. c + 4 deps, eager | 98.6 (98.6–98.8) | 98.6 (98.6–98.8) | 26.9 (26.9–27.2) | 0.01 (0.00–0.01) |
| e. c + 4 deps, lazy | 72.4 (72.2–72.4) | 72.4 (72.2–72.4) | 16.5 (16.4–16.5) | 0.01 (0.01–0.01) |

`ps` and `process.memoryUsage().rss` agree to within 0.1 MiB. The `ps` CPU column in the script reads
0.00 % for every variant except isolated 0.10 % steps (its resolution), so it is not repeated here.

Deltas against b (44.8 MiB): SDK +27.6 MiB, four deps eager +41.7 MiB, SDK and deps eager +53.8 MiB, SDK and
deps lazy +27.6 MiB.

### 4.2 Time from spawn (ms, median (min–max))

| Variant | to `READY` | to `initialize` answer | to `tools/list` answer |
|---|---|---|---|
| a. bare node | 48 (25–49) | n/a | n/a |
| b. hand-rolled loop | n/a | 50 (46–54) | 50 (46–54) |
| c. SDK | n/a | 130 (125–145) | 132 (127–147) |
| d. b + 4 deps, eager | n/a | 206 (183–223) | 207 (184–223) |
| d. b + 4 deps, lazy | n/a | 51 (48–54) | 51 (48–54) |
| e. c + 4 deps, eager | n/a | 254 (203–268) | 256 (205–270) |
| e. c + 4 deps, lazy | n/a | 121 (117–134) | 123 (118–136) |

Bare `node` took 25 ms in one run and 44–49 ms in the other four, so the first-run minimum is probably a
warm file cache, not a distribution to rely on. Start-up includes Node's own boot, which is the whole of
variant a.

### 4.3 After the first use of the four deps, and idle CPU outliers

After one `tools/call` that loads and uses defuddle, linkedom, turndown and unpdf (Node 24.16.0, 5 runs):

| Variant | First-use round trip (ms) | Idle RSS after use, `ps` (MiB) | `heapUsed` (MiB) | CPU (%) |
|---|---|---|---|---|
| d. b + 4 deps, eager | 80 (78–89) | 98.4 (74.5–98.7) | 23.7 (23.7–23.8) | 0.01 (0.00–0.01) |
| d. b + 4 deps, lazy | 217 (208–265) | 99.5 (96.8–99.6) | 23.6 (22.7–24.4) | 0.01 (0.01–0.01) |
| e. c + 4 deps, eager | 83 (82–96) | 116.0 (99.4–116.2) | 36.5 (36.5–36.9) | 0.00 (0.00–0.01) |
| e. c + 4 deps, lazy | 219 (207–229) | 115.0 (111.3–115.4) | 31.5 (26.9–32.3) | 0.01 (0.00–0.01) |

Using the deps raises RSS by about 54 MiB over b and by about 43 MiB over c, whether they were loaded
eagerly or lazily. The cost of lazy loading is an extra 137 ms (217 − 80) and 136 ms (219 − 83) on the first call.

Low RSS readings. In the final run, 0 of 35 idle samples and 2 of 20 after-use samples read far below their
siblings (74.5 and 99.4 MiB, against about 98 and 116). In an earlier full run of variants a–d on the same
machine minutes before (same script, 5 runs, same medians within 0.2 MiB), 2 of 25 idle samples read 34.7
and 34.9 MiB (about 10 MiB low) and one after-use sample read 70.0 MiB (about 30 MiB low). The cause was not
investigated. It is consistent with macOS compressing idle pages on an 8 GiB machine under load, which
`ps` RSS does not count, but that was not verified. Medians are not affected; the ranges in this note show
the outliers.

Idle CPU on Node 22.23.5 (3 runs, same script). RSS is 4–6 MiB lower than on Node 24 for every variant
(for example a 40.1 MiB, b 40.3, c 67.1, d-eager 80.9, d-lazy 40.4, e-eager 92.9, e-lazy 66.9), and
spawn → `tools/list` is within 8 ms of Node 24 (b 50, c 136, d-eager 211, d-lazy 46, e-eager 264, e-lazy 123).
CPU differs: some 10 s windows showed 0.77–1.46 % on Node 22 (most often variants c and e-lazy, and the
after-use windows), against ≤ 0.01 % in every window on Node 24. A 25-second trace of CPU per second (an ad hoc
script, not committed) showed the cause for variant c on Node 22: about 0.4 ms of CPU per second (the probe
itself), then 45 ms and 41 ms in two consecutive seconds, then 0.4 ms again. That is one burst of about
85 ms, roughly 7–8 s after start. `node --trace-gc` on the same child printed a
`Mark-Compact (reduce) ... heap 30.2 MB -> 13.7 MB` at 8229 ms, which matches the timing. So the cost is a
one-off after start-up, not a steady draw, and it falls inside the 5–15 s window used here. Node 24 did not
show it in the 25 s trace or in any of the 55 windows of the main run. This is the observed correlation; I did
not confirm V8's memory reducer as the mechanism beyond that trace line.

## 5. Options compared

What lazy imports buy, from §4 (Node 24, SDK server, c versus e):

| | e. eager | e. lazy | Difference |
|---|---|---|---|
| Idle RSS before first use | 98.6 MiB | 72.4 MiB | lazy saves 26.2 MiB |
| Spawn → `tools/list` | 256 ms | 123 ms | lazy saves 133 ms |
| Idle RSS after first use | 116.0 MiB | 115.0 MiB | none |
| First-call round trip | 83 ms | 219 ms | lazy costs 136 ms |

So lazy loading helps if most sessions never call `fetch_page` (or never touch HTML and PDFs), and does
nothing for a session that does. A server that exits when idle, or a worker that is restarted per request,
would turn "after first use" back into "before first use". This note does not measure either.

## 6. Proposed ceiling (an option, not a decision)

The ceiling is for the resident server process with the nine placeholder tools. These ranges are derived
from the medians and maxima above, plus headroom for what the harness leaves out: the repo's own tool code
(not measured), Node 22 (measured 3 runs only), and request-time memory (not measured at all).

| Metric | Measured worst case (SDK + 4 deps) | Proposed ceiling range | Reasoning |
|---|---|---|---|
| Idle RSS, before first tool use | 72.4 MiB lazy, 98.8 MiB eager (Node 24) | 96–128 MiB | The low end admits the lazy SDK server (72.4 MiB) with about 24 MiB for tool code and rejects the eager one (98.6–98.8 MiB). 128 MiB admits the eager one with about 29 MiB of headroom. |
| Idle RSS, after the deps were used once | 116.2 MiB (Node 24), 108.3 MiB (Node 22) | 128–160 MiB | One use pushes any variant to about 115 MiB with a tiny page and PDF. Real pages need more; this range is a guess for steady state, and the peak during extraction needs its own measurement. |
| Idle CPU, averaged over 10 s or longer | ≤ 0.01 % (Node 24), up to 1.46 % in a window holding the Node 22 burst | 0.5–1 % of one core, averaged over 60 s | Over 60 s the 85 ms burst is about 0.14 %. A 10 s window can show about 1 %. |
| Spawn → first `tools/list` answer | 270 ms (Node 24, eager, max of 5) | 300–500 ms | Measured with a warm file cache on one machine. A cold start after boot was not measured. |

A tighter RSS ceiling (the bottom of each range) forces lazy imports. A looser one (the top) makes lazy
imports optional for RSS, though they still save 133 ms at start-up.

## 7. What could not be verified

- Peak RSS and CPU during a request (large HTML page, a PDF at the repo's page cap). Only idle after one
  small request was measured.
- The repo's own code. Variants b to e serve placeholder tools. Loading `dist/cli.mjs` or `src/` adds
  parsing and heap use that is not in these numbers.
- Idle behavior over minutes or hours (leaks, timers). Each run observed 15 s per phase.
- Node 22 beyond three runs, and any Node other than 22.23.5 and 24.16.0.
- Machines other than one 8 GiB Apple A18 Pro MacBook. Linux and Windows RSS accounting differs.
- The cause of the occasional low RSS samples (§4.3) and the exact mechanism of the Node 22 CPU burst.
- A cold start (after reboot or after the file cache is dropped). All start-up times are warm.
- The SDK's other transports or features (HTTP, resources, prompts). Only `McpServer` with `registerTool`
  over stdio was measured.
- SDK v2. Only 1.32.2 was measured; it was the npm `latest` on the date above.

## 8. Reproducing

```sh
git coworktree add -b research/mcp-footprint ../pi-research-tools-research-mcp-footprint master  # or any checkout
cd ../pi-research-tools-research-mcp-footprint
node scripts/measure-mcp-footprint.mjs \
  --repo-node-modules /path/to/checkout/with/node_modules \
  --runs 5 --settle 5 --window 10 --json /tmp/mcp-footprint-results.json
```

The script creates `/tmp/mcp-footprint` (override with `--work-dir`), runs
`npm install --save-exact @modelcontextprotocol/sdk@1.32.2` there on first use, symlinks `defuddle`,
`linkedom`, `turndown` and `unpdf` from `--repo-node-modules` into it, writes the child programs, and
prints the machine info and the three tables. `--only a,b,c,d-eager,d-lazy,e-sdk-eager,e-sdk-lazy` selects
variants. `--repo-node-modules` defaults to `../node_modules` next to the script, which does not exist in a
fresh worktree. A full run with the defaults takes about 17 minutes (7 variants, 5 rounds); use `--settle 1 --window 2` for a
smoke test (a few minutes), whose numbers are not comparable. To measure Node 22, run the script with
that binary (`/tmp/node22/node_modules/.bin/node scripts/measure-mcp-footprint.mjs ...`); the children use
`process.execPath`.
