# Rust-based TypeScript tooling

Research date: 2026-12-08.

## Decision

| Need | Tool | Version | Why |
|---|---|---|---|
| Lint | `oxlint` | 1.97.0 | Stable 1.x Rust linter with TypeScript support and a type-aware mode backed by `tsrs`. |
| Format | `oxfmt` | 0.82.0 | Rust formatter with Prettier-compatible output. It is still 0.x, so the version is pinned exactly. |
| Typecheck | `tsrs` | 7.1.0-rc.1 | The Oxc Rust port of the TypeScript compiler. It is a release candidate, so it is cross-checked against stable TypeScript 7. |
| Stable typecheck | `typescript` | 7.0.2 | The official native TypeScript compiler. It provides a stable comparison for `tsrs`. |
| Node types | `@types/node` | 26.6.11 | Required because TypeScript 7 defaults `types` to `[]`. |

`tsrust` is not used. It is a different, single-author Rust compiler crate, not the Oxc typechecker
shown on the Oxc typechecker page. `tsrs` is the npm package used here.

## Configuration

- `.oxlintrc.json` enables the default correctness rules and test-file overrides for rules that are
  noisy in mock-heavy tests.
- `lint:type-aware` runs Oxlint with `tsrs` type information and fails on warnings.
- `.oxfmtrc.json` uses two-space indentation, 100-column lines, double quotes, semicolons, and
  trailing commas. Fixtures, docs, generated files, and `package.json` are excluded.
- `tsconfig.json` uses strict NodeNext settings and checks both source and test files.
- `npm run check` runs lint, type-aware lint, format check, both typecheckers, and tests.

## Sources

- [Oxc typechecker / tsrs](https://oxc.rs/docs/guide/usage/typechecker.html)
- [tsrs package and README](https://www.npmjs.com/package/tsrs)
- [Oxlint overview](https://oxc.rs/docs/guide/usage/linter)
- [Oxlint type-aware linting](https://oxc.rs/docs/guide/usage/linter/type-aware)
- [Oxfmt overview](https://oxc.rs/docs/guide/usage/formatter)
- [TypeScript 7.0 announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- [tsrust crate](https://crates.io/crates/tsrust) and [ferrotype/tsr](https://github.com/ferrotype/tsr)

## Verification

`npm run check` passes on 2026-12-08: 0 lint warnings/errors, 0 type-aware lint warnings/errors,
formatted files, clean `tsrs` and `tsc` runs, and 183 passing tests.
