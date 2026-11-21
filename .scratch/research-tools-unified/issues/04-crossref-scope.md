# Cakupan Crossref

Type: research
Status: open
Blocked by: none

## Question

Crossref punya ~11 kapabilitas (search, work detail, cite, resolve DOI, references, related,
snowball, author, journal, funder, topic analysis). Kita hanya punya slot untuk `cite` dan
`snowball`.

Cari tahu:

- Endpoint mana yang dipakai `cite` untuk APA / IEEE / BibTeX / RIS — Crossref `works/{doi}` lalu
  transform sendiri, atau ada endpoint format langsung? CSL style bisa dipakai?
- `snowball` butuh references **dan** citations (yang mengutip). Crossref memberi references;
  citations biasanya lewat OpenAlex. Konfirmasi pembagian ini.
- Rate limit Crossref tanpa `mailto` vs dengan `mailto` — seberapa besar bedanya.

Jawab dengan endpoint konkret dan contoh respons.
