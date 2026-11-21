# Commit WIP dan buat remote

Type: task
Status: open
Blocked by: none

## Question

`~/dev/pi-research-tools` punya 3 file yang belum di-commit dan belum punya remote sama sekali.

Kerjakan:

1. Putuskan nasib tiap file WIP:
   - `src/providers/sciencedirect.ts` — sudah diputuskan keluar. **Buang.**
   - `src/providers/garuda-detail.ts` — masuk, diserap ke `paper_detail`. **Commit.**
   - `src/garuda-detail.test.ts` — ikut `garuda-detail.ts`. **Commit.**
2. Hapus `playwright` dari `dependencies` dan `search_sciencedirect` dari `src/index.ts`.
3. Commit sisanya.
4. `gh repo create amaldevice/pi-research-tools --private --source=. --push`.

Selesai kalau `git remote -v` menunjuk ke `amaldevice/pi-research-tools` dan working tree bersih.
