# `paper_detail` merges per field, not per provider

`paper_detail` takes one `id` and detects its type — DOI, arXiv id, GARUDA id, or a URL to resolve
first. It fans out to Crossref, OpenAlex, and Semantic Scholar, plus arXiv when the id is an arXiv
one, and merges the responses field by field under explicit precedence. Precedence is per field
because the order providers answer in is decided by network latency, not by data quality.

## Considered Options

- **One primary provider with a fallback**: rejected — Crossref frequently carries no abstract and
  Semantic Scholar frequently carries no PDF URL, so a single winner silently drops fields the
  other providers already had.
- **An array of every value per field**: rejected — it moves conflict resolution onto the model,
  which is the work this tool exists to absorb.
- **First provider to answer wins**: rejected — that is latency, not quality.

## Consequences

- Precedence: `title`, `authors`, `year`, `venue`, `doi` from Crossref; `arxivId` from arXiv, then
  Semantic Scholar; `pdfUrl` from OpenAlex `open_access`, then Semantic Scholar `openAccessPdf`;
  `abstract` from whichever provider has one, and the **longest** when several do.
- Citation count comes from OpenAlex alone. Three providers return three different numbers for one
  DOI — 9 versus 13 on a live sample — and showing all three invites the model to pick the number
  that suits its argument.
- GARUDA ids are accepted, with dedup falling back to the normalized title per ADR 0002.
- A GARUDA article without a DOI is never resolved to one by title search. A near-match on an
  Indonesian title would map to the wrong DOI, which is worse than having none.
- Providers return `Paper[]`; rendering moves to one shared function. Parsing and rendering must
  not be mixed again — the previous shape concatenated authors into `title` and metadata into
  `snippet`, which `paper_detail` would have had to re-parse.
