# Key yang belum ada

Type: task
Status: open
Blocked by: none

## Question

Env sudah punya `OPENALEX_API_KEY`, `HF_TOKEN`, `TAVILY_API_KEY`, `EXA_API_KEY`,
`FIRECRAWL_API_KEY`. Yang belum:

1. `CROSSREF_MAILTO` — isi dengan email, taruh di `~/.zshrc` dekat `OPENALEX_API_KEY`
   (sekitar baris 89). Nol signup, langsung masuk polite pool.
2. `SEMANTIC_SCHOLAR_API_KEY` — daftar gratis, atau jalankan keyless dulu dan lihat apakah
   kena 429?

Selesai kalau `env | rg CROSSREF` mengembalikan nilai, dan keputusan soal S2 tercatat di
`## Answer`.
