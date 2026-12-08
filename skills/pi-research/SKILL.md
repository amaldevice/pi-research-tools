---
name: pi-research
description: Academic paper research through the `pi-research` CLI. Use to find papers by topic, resolve a DOI, arXiv id, or paper URL into one record, format a citation (APA, IEEE, BibTeX, RIS, CSL-JSON), walk a paper's references and citations, download an arXiv PDF, or look up HuggingFace models and datasets.
---

# pi-research

Run `pi-research` from your shell tool. `pi-research --help` lists every subcommand and flag; read it before the first call.

If the command is missing, stop and tell the user to install it from the repository README (`Install` section).

## Pick the command

| Need                                 | Command                       |
| ------------------------------------ | ----------------------------- |
| Papers on a topic                    | `search`                      |
| One full record for a known paper    | `detail <id>`                 |
| Formatted reference                  | `cite <doi> --format <style>` |
| Related work one hop out             | `snowball <doi>`              |
| arXiv PDF on disk                    | `download <arxivId>`          |
| alphaXiv search                      | `alpha`                       |
| HuggingFace models, datasets, spaces | `hf`                          |

## Steps

1. **Search.** `pi-research search "<query>" --json`. Done when every paper you will cite has a DOI or arXiv id from the output.
2. **Check the `errors` array** in the JSON. A provider listed there failed, so the result list is partial. Name the failed providers in your answer. Retry once after a pause when the failure is a timeout or a 429.
3. **Resolve.** `pi-research detail <id> --json` for any paper whose abstract or venue you quote. Done when each quoted field comes from a `detail` output.
4. **Cite.** `pi-research cite <doi> --format <style>`. Done when each reference was produced by `cite`, never typed from memory.

## Rules

- Pass `--json` when you will read the output. The plain rendering is for humans and drops fields.
- Run commands one at a time, three seconds apart. arXiv's Terms of Use require that rate, and each CLI call is a separate process, so the built-in throttle cannot see your other calls.
- `cite` and `snowball` take a DOI, and an arXiv id fails. For an arXiv-only paper, use its DataCite DOI `10.48550/arXiv.<id>`, for example `10.48550/arXiv.2005.11401`.
- Exit codes: `0` success, `1` tool or runtime error (message on stderr), `2` usage error.
- `download` writes to `~/Downloads/arxiv/`.
- Optional environment variables raise limits: `CROSSREF_MAILTO` (your email), `OPENALEX_API_KEY`, `HF_TOKEN`. Every provider works without them.
