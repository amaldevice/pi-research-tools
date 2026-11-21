# Kebijakan fan-out

Type: grilling
Status: open
Blocked by: none

## Question

`academic_search` menembak 6 provider setiap panggilan (arXiv, Semantic Scholar, OpenAlex,
Crossref, GARUDA, IEEE).

- Timeout per provider?
- Parallel semua, atau wave (berhenti setelah N sukses)?
- Bagaimana melaporkan partial failure supaya model tahu cakupan yang hilang, bukan diam-diam
  menganggap hasilnya lengkap?
- Provider mana yang jadi default kalau `provider` tidak diisi?
