# `paper_detail`: sumber dan merge

Type: grilling
Status: open
Blocked by: none

## Question

`paper_detail` menerima DOI / arXiv ID / URL. Sumber mana yang di-query, dan bagaimana
menangani konflik?

- Judul, jumlah penulis, dan tahun sering beda antar Crossref / OpenAlex / Semantic Scholar.
  Sumber mana yang menang, dan apakah itu tetap per-field?
- Apakah `paper_detail` melakukan fan-out juga, atau satu sumber primer + fallback?
- Apakah `garuda_detail` benar-benar bisa diserap ke sini, atau GARUDA butuh jalur sendiri
  karena tidak semua artikelnya punya DOI standar?
