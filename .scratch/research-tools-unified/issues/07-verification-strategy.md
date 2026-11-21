# Strategi verifikasi

Type: grilling
Status: open
Blocked by: none

## Question

Bagaimana kita tahu tool-nya benar?

- Unit test fixture (tanpa network) untuk parser dan merger — bagian mana yang wajib?
- Live smoke test manual — seberapa sering dijalankan, dan bagaimana menghindari rate limit?
- Provider mana yang realistis di-mock, mana yang harus diuji hidup?
- Apakah `prepareLoadout` (mekanik hiding) perlu tes sendiri, mengingat kegagalannya silent —
  tool muncul lagi di konteks utama tanpa error?

Repo sudah punya `vitest` dan `src/search.test.ts`.
