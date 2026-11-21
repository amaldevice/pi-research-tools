# Unified academic research tools for pi

Label: `wayfinder:map`

## Destination

`pi-research-tools` aktif dan jalan di pi: tujuh tool akademik (arXiv, Semantic Scholar,
OpenAlex, Crossref, GARUDA, IEEE, alphaXiv, HuggingFace) ter-hide di balik codemode, teruji,
dengan `research_tools` sebagai satu-satunya pointer yang dilihat model.

Selesai berarti: `pi` load package-nya, `tools.academic_search({ query: "..." })` berhasil dari
skrip codemode, dan konteks utama tetap lean (nol deklarasi tool riset).

## Notes

**Effort ini membawa eksekusi.** Destination-nya adalah package yang bekerja, bukan spec.
Task ticket boleh berisi langkah build yang harus selesai sebelum keputusan berikutnya bisa
diambil. Ini override eksplisit terhadap default "plan, don't do".

**Charter dari sesi charting — sudah diputuskan, jangan dibuka lagi:**

- Rumah tunggal: `~/dev/pi-research-tools`. Package **self-hide** lewat `prepareLoadout` sendiri.
- `~/.pi/agent/extensions/hide-research-tools.ts` **dihapus**. Daftar nama pi-web-access pindah
  ke package. Satu pointer, satu tempat menambah tool.
- Permukaan tool: **hybrid**, 7 tool — `academic_search`, `paper_detail`, `download_paper`,
  `cite`, `snowball`, `alpha_search`, `hf_search`.
- Port TypeScript manual. Bukan MCP, bukan import `@companion-ai/feynman` — kecuali alphaXiv
  yang memakai `@companion-ai/alpha-hub`.
- Domain: ML/CS + Indonesia. Biomedis keluar.
- Granularitas murah: tool hidden di balik codemode ≈ 0 token konteks utama, jadi jumlah tool
  bukan alasan desain.
- Env sudah tersedia: `OPENALEX_API_KEY`, `HF_TOKEN`, `TAVILY_API_KEY`, `EXA_API_KEY`,
  `FIRECRAWL_API_KEY`.

**Skill yang relevan:** `grilling`, `domain-modeling`, `tdd`, `research`.

**Catatan operasional:** tidak ada tool subagent di sesi ini, jadi ticket `research` tidak bisa
di-fire otomatis. Resolve manual atau di sesi lain.

## Decisions so far

<!-- kosong — belum ada ticket yang resolve -->

## Not yet specified

- Provenance / citation tracking lintas sesi. Feynman menulis file provenance untuk `/lit`,
  `/deepresearch`, `/recipe`. Apakah kita butuh?
- `download_paper` untuk non-arXiv: DOI → PDF publisher, hampir pasti kena paywall. Perlu?
- Caching hasil pencarian lintas sesi (`.cache/` atau SQLite). Belum jelas apakah masalahnya
  nyata.
- Pembagian tugas dengan `web_search` / `fetch_content` dari pi-web-access — kapan pakai yang
  mana, dan apakah `academic_search` perlu fallback ke web untuk topik yang belum jadi paper.
- PDF full-text extraction: membaca isi paper, bukan cuma metadata. Feynman punya
  `europepmc-fulltext` dan `datalab-pdf-extract`; pi-web-access punya `extract.ts`.
- Apakah `snowball` perlu traversal multi-hop (BFS sitasi) atau cukup satu hop.

## Out of scope

- **ScienceDirect / Playwright** — dependency browser ~300MB, lambat, rapuh terhadap 403
  Elsevier. Ditambah lagi kalau terbukti perlu, sebagai effort terpisah.
- **Biomedis** — PubMed, Europe PMC, bioRxiv, medRxiv, ChEMBL, gnomAD, Ensembl, ClinicalTrials,
  dan ~30 provider feynman lain. Domain ML/CS + Indonesia.
- **MCP `mcp-tools` sebagai jalur** — 79 tool, subprocess Python + `uv`, output di luar kendali,
  tidak bisa di-unit-test dari sisi pi.
- **Load `@companion-ai/feynman` sebagai package pi** — membawa header, slash command, dan CLI
  baggage untuk kapabilitas yang tidak dipakai.
