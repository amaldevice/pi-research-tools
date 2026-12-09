# Page extraction stack for `fetch_page`

Ticket: [amaldevice/pi-research-tools#53](https://github.com/amaldevice/pi-research-tools/issues/53)
("Research: page extraction stack for fetch_page"), child of #49, blocks #57.

Question: which libraries should `fetch_page` use for HTML → Markdown and PDF → text? Candidates:
`@mozilla/readability` + `linkedom` + `turndown`, `defuddle`, and `unpdf` for PDFs. The repo has no runtime
dependencies today.

Everything below was measured on 2026-12-09 on one machine (macOS, Darwin arm64) in a scratch directory
under `/tmp`. The repo checkout was not modified. Numbers marked "registry" come from `npm view`; numbers
marked "measured" come from a fresh install, an esbuild run, or a script run. Section 7 lists what was
not verified.

## 1. TL;DR

| | Readability + linkedom + turndown | defuddle (+ linkedom + turndown) | unpdf |
|---|---|---|---|
| Role | HTML → Markdown | HTML → Markdown | PDF → text |
| Install size, with transitive deps | 5,847 KiB / 23 pkgs | 11,699 KiB / 27 pkgs | 2,479 KiB / 1 pkg |
| esbuild bundle, unminified | 1.50 MB | 3.49 MB | 2.04 MB |
| esbuild bundle, minified (gzip) | 0.78 MB (242 KB) | 1.75 MB (534 KB) | 1.39 MB (437 KB) |
| Native addons / install scripts | none / none | none / none | none / none |
| Runs on Node 22 | yes (22.2.0, 22.23.5) | yes (22.2.0, 22.23.5) | yes (22.2.0, 22.23.5) |
| Code blocks out of the box | lost for `<pre>` without `<code>` (Sphinx, GitHub-highlighted blogs) | kept | n/a |
| Tables out of the box | not converted (turndown core has no table rule) | converted, including block content in cells | flattened to text lines |

**Recommendation.**

- PDF: `unpdf` (`extractText`, `mergePages: true`). It is the only candidate, it needs no native addon, and
  it works as one esbuild bundle.
- HTML: `defuddle` with `linkedom` and `turndown`. It was clearly better on code blocks, tables, heading
  text and absolute links, and needed no custom rules. It costs about 2.0 MB more unminified bundle
  (1.0 MB minified) and about 5.9 MiB more install than the Readability stack.
- Fall back to Readability + linkedom + turndown + `turndown-plugin-gfm` only if bundle size is a hard
  limit. It then needs about 15 lines of custom code (§4.3) and still produces broken tables in some cases.
- Pin exact versions. defuddle is `0.x` and published 27 releases in the last 12 months; its `dist/node.js`
  marks string and JSDOM input as deprecated, to be removed in the next major.

## 2. Sources and method

| ID | Source |
|---|---|
| S1 | npm registry, `npm view <pkg>` for version, license, `dist.unpackedSize`, `engines`, `time` |
| S2 | Installed `package.json` files under `node_modules` (dependencies, optional deps, peer deps, `exports`, license) |
| S3 | `defuddle@0.19.13` `dist/` source and README (`markdown.js`, `utils/linkedom-compat.js`, `node.js`) |
| S4 | `unpdf@3.0.0` `package.json` and `dist/` |
| S5 | GitHub API `repos/<owner>/<repo>` (`pushed_at`, `archived`, `open_issues_count`) |

Steps:

1. Fresh `npm i` of each stack in an empty directory. Install size is the sum of file sizes (apparent
   bytes, not disk blocks) under `node_modules`. `du -sk` reports larger numbers because of block rounding
   (readability stack 9,224 KB, defuddle 16,084 KB, unpdf 2,544 KB); this note uses apparent bytes.
2. Bundle each stack with the repo's esbuild (0.28.2 from the worktree `node_modules`) using
   `bundle: true, platform: "node", format: "esm", target: "node22"`, the same options as
   `scripts/build-cli.mjs`. Each variant was built unminified and minified. The built bundles were copied to
   a directory with no `node_modules` above it and run there, which shows they do not need their
   dependencies at run time.
3. Run each bundle on three primary samples plus two extra HTML pages, on Node 22.23.5 and Node 24.16.0
   (and Node 22.2.0 for a smoke test). Node 22 came from `npm i node@22` into the scratch directory because
   the machine default is Node 24.
4. Quality was judged by counting headings, fenced code blocks and tables in the output, probing for known
   nav, footer and sidebar strings, comparing each `<pre>` in the source against the output, and reading the
   outputs. There is no gold set.

Samples (fetched 2026-12-09 with `curl`):

| Key | Type | URL | Size |
|---|---|---|---|
| `docs` | docs page (primary) | https://developer.mozilla.org/en-US/docs/Web/HTML/Element/table | 248,667 B |
| `blog` | blog post (primary) | https://jvns.ca/blog/2024/11/18/how-to-import-a-javascript-library/ | 35,400 B |
| `bitcoin` | small PDF (primary) | https://bitcoin.org/bitcoin.pdf | 184,292 B, 9 pages |
| `docs2` | docs page (extra, Sphinx) | https://docs.python.org/3/library/json.html | 116,296 B |
| `blog2` | blog post (extra) | https://simonwillison.net/2024/Dec/19/one-shot-python-tools/ | 25,432 B |
| `attention` | PDF (extra, two columns, a table) | https://arxiv.org/pdf/1706.03762 | 2,215,244 B, 15 pages |

## 3. Package facts

### 3.1 Registry metadata, verified

All values match the metadata in the ticket.

| Package | Version | License | Unpacked size (S1) | `engines.node` | Published | Releases in the 365 days before 2026-12-09 | Repo `pushed_at` (S5) |
|---|---|---|---|---|---|---|---|
| `@mozilla/readability` | 0.6.0 | Apache-2.0 | 154,574 B | >=14 | 2025-03-03 | 0 | 2026-08-04 |
| `turndown` | 7.2.5 | MIT | 193,256 B | >=18 | 2026-11-04 | 3 | 2026-12-06 |
| `linkedom` | 0.18.15 | ISC | 1,190,822 B | >=16 | 2026-11-01 | 3 | 2026-11-01 |
| `defuddle` | 0.19.13 | MIT | 2,831,950 B | none declared | 2026-11-20 | 27 | 2026-11-21 |
| `unpdf` | 3.0.0 | MIT | 2,537,451 B | none declared | 2026-12-07 | 18 | 2026-12-07 |
| `turndown-plugin-gfm` (extra) | 1.0.2 | MIT | 24,306 B | none declared | not checked | not checked | 2023-05-19 |

No candidate repo is archived (S5). Version counts on npm: readability 8, turndown 28, linkedom 220,
defuddle 55, unpdf 58.

### 3.2 Dependency shape

- `defuddle` (S2, S3): `dependencies` are `commander` and `mathml-to-latex`. `linkedom`, `temml` and
  `turndown` are listed under `optionalDependencies`, but npm installs optional dependencies by default, and
  on the Node path they are not optional in practice: `dist/markdown.js` does a top-level
  `require("turndown")`, and `dist/utils/linkedom-compat.js` does a top-level `require("linkedom")`.
  `temml` is loaded lazily from `dist/elements/math.full.js`. The README says `defuddle/node` takes a DOM
  `Document` from linkedom, JSDOM or happy-dom. This note used linkedom. An install with
  `npm i defuddle --omit=optional` is 3,884 KiB with 4 packages; I did not run extraction from that tree, so
  I cannot say what breaks.
- `unpdf` (S4): zero dependencies. `pdfjs-dist` and `@napi-rs/canvas` are optional peer dependencies, marked
  optional in `peerDependenciesMeta`. pdf.js is bundled inside `dist/pdfjs.mjs` (1.4 MB). The bundles above
  ran text extraction with neither peer installed. Image rendering, the only feature that needs
  `@napi-rs/canvas`, was not exercised.
- `linkedom`: optional peer `canvas >= 2`, not needed and not installed.
- `@mozilla/readability`: no dependencies. `turndown`: one dependency, `@mixmark-io/domino`
  (`BSD-2-Clause AND MIT`).

### 3.3 Licenses (from installed `package.json`, 30 packages in the combined tree)

| License | Packages |
|---|---|
| MIT | defuddle, unpdf, turndown, turndown-plugin-gfm, commander, mathml-to-latex, @xmldom/xmldom, temml, html-escaper, htmlparser2, dom-serializer (2 versions) |
| ISC | linkedom, boolbase, uhyphen |
| BSD-2-Clause | css-select, css-what, domelementtype, domhandler, domutils, entities, nth-check |
| Apache-2.0 | @mozilla/readability, cssomnom |
| `BSD-2-Clause AND MIT` | @mixmark-io/domino |

No GPL, LGPL or unlicensed package. The repo is MIT, so Apache-2.0 packages require carrying their license
and notice text if bundled into `dist/cli.mjs`. unpdf's `dist/licenses/` also ships `LICENSE_BROTLI`.

### 3.4 Node 22 and native addons (measured)

- `find node_modules -name '*.node'` returns 0 files and `find -name binding.gyp` returns 0 in the combined
  tree. No package in `package-lock.json` has `hasInstallScript`.
- Every bundle imported and ran on Node 22.23.5, Node 22.2.0 (HTML and PDF smoke test) and Node 24.16.0.
- The combined bundles `combo-rdb` and `combo-defuddle` (HTML + PDF in one file) also ran on Node 22.23.5
  and 24.16.0.
- The bundles contain no top-level `import` statements and ran from a directory with no `node_modules`.
  linkedom tries `require("canvas")` inside a try/catch and falls back to its own shim, so the optional
  `canvas` peer is not needed.
- unpdf looks for `pdfjs-dist` only to locate pdf.js standard-font, CMap and wasm data files, inside a
  try/catch (`import.meta.resolve("pdfjs-dist/package.json")`). Without `pdfjs-dist` installed, that lookup
  is skipped. Both sample PDFs extracted correctly without it; PDFs that depend on non-embedded standard
  fonts or CJK CMaps were not tested (§7).

## 4. Measurements

### 4.1 Install size (fresh `npm i`, apparent bytes)

| Stack | KiB | Files | Packages (transitive) |
|---|---|---|---|
| `@mozilla/readability` + `linkedom` + `turndown` | 5,847 | 1,185 | 23 |
| same + `turndown-plugin-gfm` | 5,871 | 1,193 | 24 |
| `defuddle` (default install, includes optional deps) | 11,699 | 1,521 | 27 |
| `defuddle --omit=optional` | 3,884 | 232 | 4 |
| `unpdf` | 2,479 | 24 | 1 |
| all of the above together | 14,352 | 1,566 | 30 |

### 4.2 esbuild bundles (esbuild 0.28.2, `target node22`, ESM, `platform node`)

Baseline for comparison: the repo's current `dist/cli.mjs`, built with `node scripts/build-cli.mjs` in the
worktree, is 371,073 B (362.4 KB, unminified).

| Entry | Bundle | Minified | Minified + gzip -9 |
|---|---|---|---|
| readability + linkedom + turndown | 1,494,427 B | 780,173 B | not measured |
| + `turndown-plugin-gfm` | 1,498,963 B | 782,216 B | not measured |
| + gfm + custom `<pre>` rule and base URL (the "rdb-gfm-pre" variant, §4.3) | 1,499,522 B | 782,633 B | 242,481 B |
| `defuddle` + `linkedom` | 3,488,437 B | 1,751,124 B | 533,685 B |
| `unpdf` | 2,038,904 B | 1,385,942 B | 437,284 B |
| rdb-gfm-pre + `unpdf` in one entry | 3,542,650 B | 2,170,531 B | 680,299 B |
| `defuddle` + `unpdf` in one entry | 5,534,194 B | 3,144,137 B | 971,421 B |

Largest contributors to the unminified bundles (esbuild metafile, `bytesInOutput`):

- rdb-gfm-pre: `@mixmark-io/domino` 551 KB, `cssomnom` 329 KB, `htmlparser2` 209 KB, `linkedom` 123 KB,
  `@mozilla/readability` 80 KB.
- defuddle: `defuddle` 703 KB, `@mixmark-io/domino` 551 KB, `htmlparser2` 468 KB, `temml` 435 KB, `cssomnom`
  358 KB, `linkedom` 328 KB, `@xmldom/xmldom` 219 KB, `mathml-to-latex` 155 KB.
- unpdf: `unpdf` 1,990 KB (pdf.js is inside this package).

esbuild emitted no warnings for any entry. Dependencies are bundled, so `dist/cli.mjs` would not need them
at run time. I did not check how pi loads `src/index.ts` (the extension entry in `package.json` `pi`), so I
cannot say whether the extension path would need these packages as installed `dependencies`.

### 4.3 Extraction quality

Output counts from the final Node 22.23.5 run. "Source" is what the page itself contains.
Headings and code-fence counts exclude content inside fences.

| Sample | Variant | Chars out | Headings | Fenced code blocks | Markdown table rows | Absolute `https://` links |
|---|---|---|---|---|---|---|
| `docs` (source: 24 `<pre>`, 2 `<table>` in `<main>`) | readability + turndown | 44,626 | 42 | 24 (0 with language) | 0 | 7 of 202 |
| | readability + turndown + gfm | 45,189 | 42 | 24 (0) | 2 | 7 of 192 |
| | readability + turndown + gfm + `pre` rule + base URL | 52,102 | 42 | 24 (0) | 2 | 192 of 192 |
| | defuddle | 40,708 | 39 | 19 (7 with language) | 11 | 145 of 160 |
| `blog` (source: 10 `<pre>`) | readability + turndown (plain or gfm) | 19,742 | 20 | 10 | 0 | 27 of 46 |
| | rdb + gfm + `pre` rule + base URL | 21,087 | 20 | 10 | 0 | 47 of 47 |
| | defuddle | 18,871 | 21 | 10 | 0 | 27 of 27 |
| `docs2` (source: 15 `<pre>`, 2 `<table>`) | readability + turndown (plain or gfm) | 33,665 / 33,897 | 12 | **0** | 0 / 2 (broken, below) | 14 of 69 |
| | rdb + gfm + `pre` rule + base URL | 38,338 | 12 | 15 | 2 (broken) | 156 of 156 |
| | defuddle | 35,059 | 12 | 15 | 19 (correct) | 101 of 144 |
| `blog2` (source: 8 `<pre>`) | readability + turndown (plain or gfm) | 6,527 | 4 | **0** | 0 | 13 of 13 |
| | rdb + gfm + `pre` rule | 6,573 | 4 | 4 | 0 | 13 of 13 |
| | defuddle | 6,553 | 4 | 4 | 0 | 13 of 13 |

For `docs`, defuddle's 19 fences against the source's 24 `<pre>` blocks: matching each `<pre>` text by its
first 60 characters, 23 of 24 appear in the defuddle output (why it has 19 fences rather than 23 was not
investigated) and 24 of 24 in the Readability output. The one defuddle miss is a `<table>` markup
example. For `blog2` I matched 5 of 8 `<pre>` blocks in both outputs by prefix; I did not investigate the
other 3 (the CSS block is present in all outputs, so the match is conservative).

Findings:

1. **Nav and footer removal: equal.** In all four HTML samples, neither tool left any probe string from the
   site header, footer, left or right sidebar, or Sphinx `related` / `sphinxsidebar` navigation.
   Remaining noise on `docs`: defuddle kept MDN's "Baseline / Widely available" banner (lines 3–14 of its
   output); Readability kept the "Help improve MDN" footer heading.
2. **Headings.** Both kept the page headings. Readability + turndown keeps the anchor link inside the
   heading text (`## [Try it](#try_it)`: 23 of 42 headings on `docs`, 19 of 20 on `blog`); defuddle emits
   plain text. On `docs`, defuddle dropped the trailing "Browser compatibility", "See also" and "Help
   improve MDN" sections; Readability kept "See also". Readability also dropped the lead paragraph of the
   MDN page ("represents tabular data"), which defuddle kept. The browser-compatibility table itself is
   absent from both because the page renders it with JavaScript.
3. **Code blocks.** Turndown's fenced-code rule needs `<pre><code>`. Pages whose `<pre>` has no `<code>`
   child (Python docs, Simon Willison's GitHub-highlighted blocks) came out as escaped prose with no fences:
   `\>>> json.dumps(\['foo', ...` instead of a code block. `docs2` lost all 15 and `blog2` lost all 4. A
   custom turndown rule for `pre` fixed both:

   ```js
   td.addRule("pre", {
     filter: "pre",
     replacement: (_c, node) =>
       `\n\n\`\`\`\n${node.textContent.replace(/\n$/, "")}\n\`\`\`\n\n`,
   });
   ```

   defuddle handled all four pages without extra code and tagged a language on 7 of 19 fences on `docs`.
   My variant of the rule tried to read a language from the class names and found none, so it never
   emits a language tag.
4. **Tables.** Turndown core has no table rule. With `turndown-plugin-gfm` (24 KB, last pushed 2023):
   a table without a header row (the MDN "Content categories" table) is left as raw `<table>...</table>`
   HTML in the Markdown; a table whose cells contain block elements (the Python docs tables, where cells
   hold `<p>`) produces cells that span several lines, which is not a valid Markdown table. defuddle
   produced valid pipe tables for all four tables, using `<br>` inside cells for lists. This is the largest
   quality gap in the comparison.
5. **Links.** Readability and linkedom give no base URL, so relative links stay relative (7 of 202 absolute
   on `docs`). Setting `Object.defineProperty(document, "baseURI", { value: url })` before
   `new Readability(document)` made all links absolute. defuddle resolves links when given the page URL.
6. **Metadata and style.** defuddle returns a cleaned title (`<table> HTML table element` instead of
   `<table>: HTML table element - HTML | MDN`) and renders admonitions as `> [!note]` callouts. Readability
   renders them as plain "Note" paragraphs. Readability's README lists `byline`, `excerpt` and
   `siteName` on the `parse()` result; I did not compare metadata fields further.

### 4.4 PDF extraction (`unpdf` 3.0.0, `getDocumentProxy` + `extractText({ mergePages: true })`)

| Sample | Pages | Chars out | Notes |
|---|---|---|---|
| `bitcoin` | 9 | 21,228 | Title, abstract and numbered section titles ("1. Introduction") come out as plain lines. Reading order is correct. Text is hard-wrapped at the PDF's line breaks. |
| `attention` (two-column) | 15 | 39,605 | Column order is correct. Section titles are plain lines ("3.2 Attention"). Table 1 comes out as space-separated lines, with no pipes. Superscripts are flattened (`O(n2 · d)`). Page numbers appear inline as lone lines. |

unpdf gives text only: no heading markup, no table structure, no hyphenation repair. The output is usable
as input to an LLM, but not as Markdown.

### 4.5 Timing and memory (indicative)

Single runs on Node 22.23.5, wall-clock inside the process, first call including JIT warm-up. Node 24.16.0
gave similar numbers.

| Variant | `docs` | `docs2` | `blog` | `blog2` |
|---|---|---|---|---|
| readability + turndown (gfm + pre rule) | 111 ms | 77 ms | 15 ms | 7 ms |
| defuddle | 248 ms | 192 ms | 37 ms | 20 ms |

| unpdf | `bitcoin` (9 pages) | `attention` (15 pages) |
|---|---|---|
| extraction | 100 ms | 257 ms |

Process peak RSS after importing the bundle only (`/usr/bin/time -l`, Node 22.23.5): bare `node -e 0` 39.8 MB;
rdb-gfm-pre 68.0 MB; defuddle 77.6 MB; unpdf 55.9 MB; combined rdb + unpdf 80.9 MB; combined defuddle +
unpdf 92.7 MB. Import wall time 0.03–0.08 s in every case.

## 5. Options compared

| | Readability + linkedom + turndown (+ gfm) | defuddle (+ linkedom + turndown) |
|---|---|---|
| Bundle (HTML only), unminified / minified | 1.50 MB / 0.78 MB | 3.49 MB / 1.75 MB |
| Code in `<pre>` without `<code>` | needs a custom rule | works |
| Tables | partial: raw HTML or broken cells | works |
| Heading text | needs link stripping | clean |
| Relative links | needs `baseURI` workaround | resolved from the URL argument |
| Custom code to maintain | about 15 lines | none observed |
| Maintenance | Readability: no npm release since 2025-03; turndown and linkedom released in the last 6 weeks; gfm plugin untouched since 2023 | one maintainer account on npm, 27 releases in 12 months, `0.x` API with deprecated input modes |
| Extraction speed | about 2x faster | slower, still under 250 ms on a 250 KB page |

## 6. What this means for `fetch_page`

1. PDF branch: `unpdf` only. The `pdfjs-dist` and `@napi-rs/canvas` peers are not needed for text.
2. HTML branch: `defuddle/node` with a linkedom `Document` and `{ markdown: true }`.
3. Bundle impact: adding both to `dist/cli.mjs` takes it from 0.37 MB to roughly 5.9 MB unminified
   (371,073 B + the 5,534,194 B standalone combined bundle, which includes shared code, so the true figure
   is a bit lower; I did not rebuild the CLI with them). With the Readability stack the same sum is roughly
   3.9 MB. The repo does not minify `dist/cli.mjs` today; minifying would remove about 39–50% of the added
   size (measured on the bundles in §4.2).
4. Split the PDF code behind a dynamic `import()` if start-up time or size matters, because 2.0 MB of the
   added bytes are pdf.js. Not tested.

## 7. What could not be verified

- Integration: the stacks were not wired into `src/` or built into `dist/cli.mjs`. The `dist/cli.mjs` growth
  is computed from standalone bundles.
- Sample coverage: four HTML pages and two PDFs, one fetch each on one date. Pages may change. Pages that
  need JavaScript to render (the MDN compat table was missing from both tools), paywalled pages, very large
  pages, non-UTF-8 pages and non-English pages were not tested.
- PDF: scanned or image-only PDFs (no OCR in unpdf), encrypted PDFs, CJK or right-to-left text, PDFs with
  non-embedded standard fonts or CMaps (the bundle runs without `pdfjs-dist`, so its font and CMap data
  files are not available), very large files (memory), and image rendering (`@napi-rs/canvas`) were not
  tested.
- Quality is judged by counts, string probes and reading the output. There is no gold set, no inter-rater
  check and no scoring of the full text.
- Node versions: tested 22.2.0, 22.23.5 and 24.16.0 on macOS arm64 only. Linux and Windows, and other 22.x
  releases, were not tested.
- defuddle without its optional dependencies was not run, so the claim that `defuddle/node` needs
  `linkedom` and `turndown` rests on reading `dist/markdown.js` and `dist/utils/linkedom-compat.js`.
- Not tried: passing a linkedom node straight to turndown and aliasing `@mixmark-io/domino` away
  (551 KB of each HTML bundle) to shrink the bundle; defuddle's `/full` or core bundles; JSDOM or happy-dom
  instead of linkedom; lighter libraries such as `node-html-markdown` or `node-html-parser`. The ticket's
  "something lighter" option is therefore not evaluated.
- Security: Readability's README says to run a sanitizer such as DOMPurify when the input is untrusted,
  because Readability does not sanitize. Whether that matters for Markdown output sent to an LLM, and how
  defuddle handles hostile HTML, was not reviewed.
- Licenses were read from `package.json` `license` fields, not from the LICENSE files or NOTICE files.
- GitHub "maintenance" is limited to `pushed_at`, archived flag and the npm release dates above. Issue
  response times, bus factor and funding were not checked. The `repos/…` API date for `mozilla/readability`
  (`pushed_at` 2026-08-04) and the latest commit date I saw (2026-07-09) disagree; I did not resolve why.
- Timings are single runs, not benchmarks.

## 8. Reproducing

The scratch directory was `/tmp/extract-research` and is not committed. In outline:

```sh
mkdir all && cd all && npm init -y && npm pkg set type=module
npm i @mozilla/readability@0.6.0 linkedom@0.18.15 turndown@7.2.5 turndown-plugin-gfm@1.0.2 \
      defuddle@0.19.13 unpdf@3.0.0
# one entry file per stack, then esbuild.build({ bundle: true, platform: "node", format: "esm",
#   target: "node22", minify: <false|true>, metafile: true }) using the worktree's node_modules/esbuild
```

Entry points used:

```js
// readability stack
const { document } = parseHTML(html);
Object.defineProperty(document, "baseURI", { value: url });
const art = new Readability(document, {}).parse();
const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
td.use(gfm); // plus the `pre` rule from §4.3
td.turndown(art.content);

// defuddle
const { document } = parseHTML(html);
(await Defuddle(document, url, { markdown: true })).content;

// unpdf
const pdf = await getDocumentProxy(new Uint8Array(buffer));
(await extractText(pdf, { mergePages: true })).text;
```
