# Crossref scope — what `cite` and `snowball` can actually call

Ticket: [amaldevice/pi-research-tools#5](https://github.com/amaldevice/pi-research-tools/issues/5) ("Cakupan Crossref"), part of [#1](https://github.com/amaldevice/pi-research-tools/issues/1).

Primary sources only. Every claim below is followed by the document that owns it; live observations are
marked as such and carry the exact request. Live calls were made 2026-11-21 with `curl`, keyless, from one
machine.

## Source index

| ID | Source |
|---|---|
| S1 | Crossref — Content negotiation — https://www.crossref.org/documentation/retrieve-metadata/content-negotiation/ |
| S2 | Crossref — REST API endpoints — https://www.crossref.org/documentation/retrieve-metadata/rest-api/ |
| S3 | Crossref — Access and authentication (rate limits) — https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/ |
| S4 | Crossref — Tips for using the REST API — https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/ |
| S5 | Crossref — `api_format.md`, Work object + `reference` field — https://github.com/CrossRef/rest-api-doc/blob/master/api_format.md |
| S6 | Crossref — Cited-by overview — https://www.crossref.org/documentation/cited-by/ |
| S7 | Crossref — Retrieve citations using Cited-by — https://www.crossref.org/documentation/cited-by/retrieve-citations/ |
| S8 | Crossref — styles artifact `GET /v1/styles` — https://api.crossref.org/v1/styles |
| S9 | OpenAlex — Authentication (keys, per-second limits, budgets) — https://docs.openalex.org/api/authentication |
| S10 | OpenAlex — Pricing overview — https://docs.openalex.org/access/pricing/ |
| S11 | OpenAlex — Example costs (per-operation prices, keyless budget) — https://docs.openalex.org/access/example-costs/ |
| S12 | OpenAlex — Work attributes (`cited_by_api_url`, `referenced_works`, `cited_by_count`) — https://docs.openalex.org/data/works/attributes |
| S13 | OpenAlex — Citations and references (how the links are built) — https://docs.openalex.org/data/works/citations/ |
| S14 | OpenAlex — Filtering (OR syntax, filter semantics) — https://docs.openalex.org/api/filtering |

## TL;DR

| Need | Owner | Endpoint |
|---|---|---|
| APA / IEEE / BibTeX / RIS string | Crossref (via doi.org) | `GET https://doi.org/{doi}` + `Accept:` header — S1 |
| CSL-JSON for own formatter | Crossref | same URL, `Accept: application/vnd.citationstyles.csl+json` — S1 |
| Backward snowball (references) | Crossref | `GET https://api.crossref.org/works/{doi}` → `message.reference[]` — S5 |
| Forward snowball (cited by, list of works) | OpenAlex | `GET https://api.openalex.org/works?filter=cites:{W…}` — S12, live-verified |
| Forward snowball from Crossref | ❌ not available openly | Cited-by needs member credentials, XML only — S6, S7 |
| Citation counts only | either | Crossref `is-referenced-by-count`, OpenAlex `cited_by_count` — S5, S12 |

---

## 1. Citation formatting

### 1.1 There is a dedicated format route, not a format path

Crossref's transform route takes the format from the `Accept` header:

```
curl -LH "Accept: application/rdf+xml" "https://doi.org/10.1126/science.1157784"
```

is equivalent to

```
curl -LH "Accept: application/rdf+xml" "https://api.crossref.org/v1/works/10.1126/science.1157784/transform"
```

— S1. There is **no** `/works/{doi}/apa` or `/works/{doi}/bibtex` path; the media type in `Accept` selects
the output, and the response `Content-Type` echoes it (S1). Path segments exist only for the JSON record,
`/works/{doi}`, its `/agency`, and the list endpoints (S2).

`https://doi.org/{doi}` is a redirect into that same transform route for Crossref DOIs — S1 states the DOI
Foundation front end "determines which registration agency holds the metadata and redirects the request",
and live-verified: `GET https://doi.org/10.1145/3368089.3409742` with `Accept: application/x-bibtex` returns
`302 → https://api.crossref.org/v1/works/10.1145%2F3368089.3409742/transform`, then `200` with
`content-type: application/x-bibtex`.

Consequence: **doi.org is registrar-agnostic** (Crossref, DataCite, mEDRA — S1). Live-verified with a Zenodo
(DataCite) DOI `10.5281/zenodo.7667476`: `application/x-bibtex` at `doi.org` returns BibTeX, while the same
`Accept` sent to `api.crossref.org/v1/works/10.5281/zenodo.7667476/transform` returns `Resource not found`.

### 1.2 The four formats we need

Formats Crossref offers via content negotiation, with the exact `Accept` values (S1):

| Format | `Accept` value |
|---|---|
| BibTeX | `application/x-bibtex` |
| RIS | `application/x-research-info-systems` |
| Formatted citation (any CSL style) | `text/x-bibliography; style=<style>; locale=<locale>` |
| CSL JSON | `application/vnd.citationstyles.csl+json` |
| (also) RDF/XML, Turtle, UNIXREF, UNIXSD | `application/rdf+xml`, `text/turtle`, `application/vnd.crossref.unixref+xml`, `application/vnd.crossref.unixsd+xml` |

— S1.

So APA and IEEE are *not* separate endpoints. They are the `text/x-bibliography` media type plus a CSL style
name:

```
curl -LH "Accept: text/x-bibliography; style=bibtex; locale=en-US" "https://doi.org/10.1126/science.169.3946.635"
```

— S1 (that example is Crossref's own). The style names come from the CSL styles repository, pinned to a
specific commit (S1), and fetched live from `GET https://api.crossref.org/v1/styles` — S1 documents that
artifact, S8 is the artifact itself.

### 1.3 Verified output, all four formats, one DOI

`10.1145/3368089.3409742` (Guizzo/Sarro/Harman, ESEC/FSE 2020). Live, 2026-11-21:

```
$ curl -sSL -H "Accept: application/x-bibtex" https://doi.org/10.1145/3368089.3409742
 @inproceedings{Guizzo_2020, series={ESEC/FSE ’20}, title={Cost measures matter for mutation testing
 study validity}, DOI={10.1145/3368089.3409742}, booktitle={Proceedings of the 28th ACM Joint Meeting on
 European Software Engineering Conference and Symposium on the Foundations of Software Engineering},
 publisher={ACM}, author={Guizzo, Giovani and Sarro, Federica and Harman, Mark}, year={2020},
 month=Nov, pages={1127–1139} }

$ curl -sSL -H "Accept: text/x-bibliography; style=apa" https://doi.org/10.1145/3368089.3409742
Guizzo, G., Sarro, F., & Harman, M. (2020). Cost measures matter for mutation testing study validity.
Proceedings of the 28th ACM Joint Meeting …, 1127–1139. https://doi.org/10.1145/3368089.3409742

$ curl -sSL -H "Accept: text/x-bibliography; style=ieee" https://doi.org/10.1145/3368089.3409742
[1]G. Guizzo, F. Sarro, and M. Harman, “Cost measures matter for mutation testing study validity,”
Proceedings of …, pp. 1127–1139, Nov. 2020, doi: 10.1145/3368089.3409742.

$ curl -sSL -H "Accept: application/x-research-info-systems" https://doi.org/10.1145/3368089.3409742
TY  - CPAPER
DO  - 10.1145/3368089.3409742
TI  - Cost measures matter for mutation testing study validity
AU  - Guizzo, Giovani
AU  - Sarro, Federica
AU  - Harman, Mark
PY  - 2020
SP  - 1127-1139
ER  -
```

(Output above is verbatim except for trailing `head` cuts and one elision marked `…`.)

### 1.4 Two gotchas worth designing around

**(a) `text/x-bibliography; style=bibtex` is not the same as `application/x-bibtex`.** Live, same DOI:

- `Accept: application/x-bibtex` → `@inproceedings{…}` (correct entry type for a proceedings paper)
- `Accept: text/x-bibliography; style=bibtex` → `@article{…}` (wrong entry type)

Both are legitimate calls under S1; the `style=bibtex` path goes through the CSL formatter, so it degrades
the type mapping. Use `application/x-bibtex` for BibTeX and keep `style=` for APA/IEEE only.

**(b) `csl+json` is not pure CSL-JSON.** Live: the response `content-type` is
`application/vnd.citationstyles.csl+json` but the body keeps Crossref-only members
(`reference-count`, `is-referenced-by-count`, `indexed`, `publisher-location`, `reference`) alongside CSL
members (`DOI`, `type`, `title`, `container-title`, `issued`, `author`). S1 warns that content negotiation
"maps from multiple schema to multiple schema … and the mapping is not always direct", so a citeproc-based
formatter must ignore unknown keys rather than validate strictly.

Also from S1: content negotiation returns **one record at a time**; for anything multi-record, use the REST
API list endpoints (S2, S4).

`select=` is a list-route feature only — every `select` example in S4 is on `/works?…` or
`/journals/{issn}/works?…`. Live, `/works/{doi}?select=DOI` returns
`{"status":"failed","message-type":"validation-failure","message":[{"type":"parameter-not-allowed","value":"select","message":"This route does not support select"}]}`.
So `cite` cannot slim the single-DOI JSON down server-side.

### 1.5 Styles available (for `cite --style`)

`GET https://api.crossref.org/v1/styles` (S1, S8). Live:

```json
{
  "status": "ok",
  "message-type": "style-list",
  "message": {
    "total-results": 2863,
    "items": ["academy-of-management-perspectives", "academy-of-management-review", "…"]
  }
}
```

`apa`, `ieee`, `chicago-author-date`, `modern-language-association` are all present (live check). Do not
hardcode a whitelist — pass the string through and let Crossref 400 on a bad style.

---

## 2. Snowballing — confirmed split

### 2.1 Backward (references): Crossref owns it

`/works/{doi}` carries `reference`: "Array of [Reference] — List of references made by the work" (S5). It
also carries `references-count` ("Count of outbound references deposited with Crossref") and
`is-referenced-by-count` ("Count of inbound references deposited with Crossref") — S5.

Each `Reference` entry is a partial record, not a full work: field names observed live were
`DOI`, `doi-asserted-by`, `key`, `unstructured`, `article-title`, `journal-title`, `volume-title`, `volume`,
`year`, `first-page`, `author`. So resolution is two-stage: entries with a `DOI` are direct lookups; entries
with only `unstructured` need text matching (Crossref does not do it for you here).

Coverage caveat, live on `10.1145/3368089.3409742`: `references-count: 97`, `len(reference) == 97`, but only
**52 of 97** entries carry a `DOI`. Depositing references is optional for members — S6 states "Depositing
references is not a requirement, but strongly encouraged". Expect unroutable reference entries.

OpenAlex gives the same edge from the other side: `referenced_works` — "OpenAlex IDs of the works this work
cites (this work ➞ others)", plus `referenced_works_count` (S12). S13 explains the tradeoff: OpenAlex matches
references to in-corpus works, so "`referenced_works` can be _shorter_ than the reference list printed in its
PDF … references to unknown works are dropped" and "many Crossref records include no references at all".
Use Crossref `reference[]` for coverage, OpenAlex `referenced_works` when you want ready-made IDs.

### 2.2 Forward (cited by): OpenAlex owns it, Crossref cannot

**OpenAlex.** The works object carries `cited_by_api_url`: "The API query for the works that cite this work:
`https://api.openalex.org/works?filter=cites:` followed by the work's ID" — S12. `cites:` is thus the
documented forward-traversal filter. Live, and this is the whole forward edge:

```
$ curl -sS "https://api.openalex.org/works/https://doi.org/10.1145/3368089.3409742?select=id,cited_by_count,cited_by_api_url"
{
  "id": "https://openalex.org/W3104355406",
  "cited_by_count": 13,
  "cited_by_api_url": "https://api.openalex.org/works?filter=cites:W3104355406"
}
```

**Crossref does not publish the list.** The public REST API exposes counts only (`is-referenced-by-count`,
S5); there is no citing-works endpoint in the endpoint table (S2). The full list lives in the separate
Cited-by service, which is member-facing:

- "The number of citations each work receives is visible to anyone through our public APIs. Through our
  Cited-by service, **members who deposit reference metadata** can retrieve … the full list of _citing
  works_" — S6.
- Retrieval requires credentials in the URL:
  `https://doi.crossref.org/servlet/getForwardLinks?usr=email@address.com/role&pwd=password&doi=…`, output
  is XML — S7.

So the ticket's assumption holds, with one correction: Crossref forward citations *exist*, but behind member
credentials, not behind the open API. Treat them as out of scope.

### 2.3 Exact endpoints for `snowball(doi)`

| Direction | Call | Returns |
|---|---|---|
| resolve seed | `GET https://api.openalex.org/works/https://doi.org/{doi}?select=id,doi,cited_by_count,cited_by_api_url,referenced_works` | one work, **free** (S11: "Get single entity — Free") |
| forward | `GET {cited_by_api_url}&per_page=100` | list of citing works (S12) |
| forward (alt) | `GET https://api.openalex.org/works?filter=cites:{W-id}` | same thing, written out (S12) |
| backward (rich) | `GET https://api.crossref.org/works/{doi}` → `message.reference[]` | partial reference entries incl. `DOI` / `unstructured` (S5) |
| backward (IDs) | the `referenced_works` field of the seed response above | OpenAlex work IDs (S12) |

Batch resolution of the backward DOIs: OpenAlex filter OR syntax accepts "up to 100 values with `|` in a
single filter" (S14), e.g.
`https://api.openalex.org/works?filter=doi:https://doi.org/10.1/a|https://doi.org/10.1/b`. That turns 52
reference lookups into one request. Watch the 100-value cap when a paper has 97 references (live case above).

---

## 3. Rate limits

### 3.1 Crossref: `mailto` moves you from `public` to `polite`

No signup or registration is required for any pool; the `mailto` parameter (or `agent` header) is the only
difference between public and polite (S3). The published limits (S3):

| Pool | Request type | Per second | Concurrency |
|---|---|---|---|
| Public | DOI lookup | 5 | 1 |
| Public | Filters and queries | 1 | 1 |
| Polite | DOI lookup | 10 | 3 |
| Polite | Filters and queries | 3 | 3 |
| Plus (paid key) | All requests | 150 | none |

Verified live against the response headers S3 points at:

```
GET /v1/works/10.1145/3368089.3409742                    → x-api-pool: public-single
                                                           x-rate-limit-limit: 5   x-concurrency-limit: 1
GET /v1/works/10.1145/3368089.3409742?mailto=…           → x-api-pool: polite-single
                                                           x-rate-limit-limit: 10  x-concurrency-limit: 3
GET /v1/works?query.bibliographic=…&rows=2               → x-api-pool: public-array
                                                           x-rate-limit-limit: 1   x-concurrency-limit: 1
```

What actually changes, in order of practical impact:

1. **Query throughput ×3 and concurrency ×3** — 1/s serial vs 3/s with 3 in flight. Search-shaped work is
   3× faster.
2. **DOI lookup ×2 and concurrency ×3** — 5/s serial vs 10/s with 3 in flight; 6× for a burst of seed DOI
   lookups.
3. **Behaviour on abuse.** Exceeding limits → `429` and you retry (S3). A *manual* block → `403`, and Crossref
   "will first make an effort to contact you to resolve the issue. For this reason we strongly recommend
   providing a `mailto` parameter in all requests" (S3). Without it there is nobody to contact.

Cost: one email string. No key, no signup (S3). This is exactly the `CROSSREF_MAILTO` env var planned in
`.scratch/research-tools-unified/issues/08-api-keys.md`.

### 3.2 OpenAlex: the model changed to a dollar budget

OpenAlex is no longer "100 req/s, be nice". It is a priced API with a free daily allowance (S9, S10):

| | No key | Free key | Annual plan |
|---|---|---|---|
| Daily budget | **$0.10**, shared per IP | **$1.00** | $20–$200+/day |
| All requests, per second | 10 | 30 | 50 |
| Searches with >5 boolean operators | 1 | 2 | 2–5 |
| Cursor paging past first page | no | yes | yes |
| Key | — | free, needs verified email | paid |

— S9 (per-second table and budget), S11 ("Without a key you get $0.10/day … A free API key gives you 10×
that"), S9 ("required for cursor paging past the first page").

Per-operation cost, per 1,000 calls (S11): **get single entity — free**; **list + filter — $0.10**;
**search (full-text) — $1**; group-by — $0.10 on a list, $1 on a search; semantic search — $1; content
download — $10.

What that buys per day (S11):

- $0.10 keyless ≈ 1,000 list/filter calls, or 100 searches.
- $1.00 with a free key ≈ 10,000 list/filter calls, or 1,000 searches.

So a free key is ~10× calls **and** 3× the per-second rate **and** cursor paging. Three practical
consequences for `snowball`:

- Every seed lookup by DOI is free (S11) — resolve freely.
- Each `cites:` page is a list call: 1 credit (§ observed below), i.e. 100 forward pages/day keyless.
- `per_page=100` and OR-batching (up to 100 values, S14) are budget features, not just latency features
  (S9 "makes your budget go much further").

`429` distinguishes the three causes; the body's `reason` is one of `requests_per_second`,
`broad_boolean_query`, `wide_or_filter`, `semantic_search`, or `daily_budget` (S9). A per-second `429` "costs
nothing and leaves your daily budget alone" — retry after `Retry-After` (S9).

Live, keyless response headers on a `cites:` list call:

```
x-ratelimit-limit: 1000            x-ratelimit-remaining: 999
x-ratelimit-limit-usd: 0.1         x-ratelimit-remaining-usd: 0.0999
x-ratelimit-credits-used: 1        x-ratelimit-cost-usd: 0.0001
x-ratelimit-reset: 71218           (seconds; resets at midnight UTC, S9)
```

and the `meta.notice` in the body states outright: "No API key, so this request shares one free daily budget
($0.10) with everyone on your network's IP address." A shared IP is therefore a real risk for a keyless
deployment — S9 says "With no key, the limits count per IP address."

Note also that the per-second ceiling changed recently: "Until 27 June 2026 every caller could send 100
requests per second; older copies of these docs say 100" (S9). Any cached knowledge of OpenAlex limits is
stale.

---

## 4. Example responses (real, trimmed)

### 4.1 `GET https://api.crossref.org/works/{doi}` — the seed + backward edge (S5)

`https://api.crossref.org/works/10.1145/3368089.3409742` (2026-11-21). Trimmed: author objects collapsed,
`reference[]` cut from 97 entries to 3, Crossref's `license`/`link`/`assertion`/`relation`/`subject`/`indexed`
omitted for length.

```json
{
  "status": "ok",
  "message-type": "work",
  "message": {
    "DOI": "10.1145/3368089.3409742",
    "type": "proceedings-article",
    "title": ["Cost measures matter for mutation testing study validity"],
    "container-title": ["Proceedings of the 28th ACM Joint Meeting on European Software Engineering Conference and Symposium on the Foundations of Software Engineering"],
    "author": [
      { "given": "Giovani",  "family": "Guizzo", "sequence": "first" },
      { "given": "Federica", "family": "Sarro",  "sequence": "additional" },
      { "given": "Mark",     "family": "Harman", "sequence": "additional" }
    ],
    "issued": { "date-parts": [[2020, 11, 8]] },
    "publisher": "ACM",
    "references-count": 97,
    "is-referenced-by-count": 9,
    "reference": [
      { "key": "e_1_3_2_2_1_1", "doi-asserted-by": "publisher", "DOI": "10.1109/VACE.2017.3" },
      { "key": "e_1_3_2_2_2_1",
        "volume-title": "Establishing Theoretical Minimal Sets of Mutants. In 2014 IEEE Seventh International Conference on Software Testing, Verification and Validation. 21-30",
        "author": "Ammann P.",
        "unstructured": "P. Ammann , M. E. Delamaro , and J. Ofutt . 2014 . Establishing Theoretical Minimal Sets of Mutants. …" },
      { "key": "e_1_3_2_2_3_1", "doi-asserted-by": "crossref", "DOI": "10.1002/stvr.1486",
        "unstructured": "A. Arcuri and L. Briand. 2014. A Hitchhiker's guide to statistical tests …" }
    ]
  }
}
```

Note `is-referenced-by-count: 9` here vs OpenAlex `cited_by_count: 13` for the same DOI — the counts are
computed differently. S6: "citations from Crossref may differ from those provided by other services because we
only look for links between Crossref-registered works". Pick one as authority and say which.

### 4.2 `GET https://api.openalex.org/works?filter=cites:{W-id}` — the forward edge (S12)

`https://api.openalex.org/works?filter=cites:W3104355406&per_page=2&select=id,doi,display_name,publication_year`
(2026-11-21). Trimmed: `meta.notice` shortened, `meta.x_query.oqo` and `group_by` omitted.

```json
{
  "meta": {
    "count": 12,
    "page": 1,
    "per_page": 2,
    "cost_usd": 0.0001,
    "x_query": { "oql": "get works citing (W3104355406)",
                 "get_rows": "works",
                 "filter_rows": [{ "column_id": "referenced_works", "value": "W3104355406" }] }
  },
  "results": [
    { "id": "https://openalex.org/W3120235480", "doi": "https://doi.org/10.1016/j.jss.2021.110905",
      "display_name": "Fast and accurate incremental feedback for students' software tests using selective mutation analysis",
      "publication_year": 2021 },
    { "id": "https://openalex.org/W3034622442", "doi": "https://doi.org/10.1109/tse.2020.3002496",
      "display_name": "Sentinel: A Hyper-Heuristic for the Generation of Mutant Reduction Strategies",
      "publication_year": 2020 }
  ]
}
```

Two things this shows: `cites:W3104355406` normalizes server-side to `referenced_works:W3104355406` (visible
in `x_query`), so the friendly alias is safe to depend on; and `meta.cost_usd` / `X-RateLimit-Credits-Used` is
1 credit per list page, matching S11.

Note also `meta.count: 12` vs `cited_by_count: 13` on the work object — S12 documents `cited_by_count` as
"the count of successful reference matches pointing at it", and the two are read at different moments.

### 4.3 `GET https://doi.org/{doi}` with `Accept: application/x-bibtex` (S1)

Full body, verbatim, plus the redirect it resolves to:

```
302 → https://api.crossref.org/v1/works/10.1145%2F3368089.3409742/transform
200   content-type: application/x-bibtex

 @inproceedings{Guizzo_2020, series={ESEC/FSE ’20}, title={Cost measures matter for mutation testing
 study validity}, url={http://dx.doi.org/10.1145/3368089.3409742}, DOI={10.1145/3368089.3409742},
 booktitle={Proceedings of the 28th ACM Joint Meeting on European Software Engineering Conference and
 Symposium on the Foundations of Software Engineering}, publisher={ACM}, author={Guizzo, Giovani and
 Sarro, Federica and Harman, Mark}, year={2020}, month=Nov, pages={1127–1139}, collection={ESEC/FSE ’20} }
```

(Line wrapping is ours; the leading space before `@` is Crossref's.)

---

## 5. What this means for the two tool slots

`cite(doi, style)` — one code path, four formats:

1. `GET https://doi.org/{doi}` with the `Accept` value for the requested style (S1). Registrar-agnostic, so
   Zenodo/DataCite/arXiv DOIs work without a separate provider.
2. Map `apa` → `text/x-bibliography; style=apa`, `ieee` → `style=ieee`, `bibtex` →
   `application/x-bibtex` (**not** `style=bibtex`, §1.4a), `ris` → `application/x-research-info-systems`.
3. Pass through any other CSL style name; the list is `GET /v1/styles` (S8) and is not worth hardcoding.
4. Optional: `application/vnd.citationstyles.csl+json` as the "return data, not a string" mode — but tolerate
   Crossref-only keys (§1.4b).
5. No `works/{doi}` JSON assembly needed; keep it only as a fallback if the transform route 404s.

`snowball(doi)` — two calls, two owners:

1. Seed: `GET https://api.openalex.org/works/https://doi.org/{doi}?select=id,cited_by_count,cited_by_api_url,referenced_works`
   — free (S11), gives both edges and both counts.
2. Forward: `GET {cited_by_api_url}` with `per_page=100` (S12). Crossref cannot do this (§2.2).
3. Backward: `GET https://api.crossref.org/works/{doi}` → `message.reference[]` (S5) for coverage, because
   OpenAlex drops unmatched references (S13); then batch-resolve the `DOI`-bearing entries through the
   OpenAlex `doi:` OR filter, max 100 values per request (S14).
4. Expect ~half the reference entries to have no DOI (52/97 live) and design the output to show them as
   unresolved rather than silently dropping them.
5. Set `mailto` on every Crossref request (S3) and `api_key` on every OpenAlex request (S9, and
   `OPENALEX_API_KEY` is already in the env per `.scratch/research-tools-unified/map.md`).

`cite` belongs to Crossref only. `snowball` is necessarily a two-provider tool — that split is real, not a
convenience.
