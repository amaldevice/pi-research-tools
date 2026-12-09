# fetch_page ends the zero-runtime-dependency property

The package had no runtime dependencies. `fetch_page` needs an HTML extractor, an HTML-to-markdown
converter, a DOM, and a PDF reader. `defuddle`, `linkedom`, `turndown`, and `unpdf` become
exact-pinned `dependencies`. Recorded in the closed ticket
[Fetch pipeline and dependency policy](https://github.com/amaldevice/pi-research-tools/issues/57).

## Decision

- All four load through dynamic `import()` on first use, so `academic_search` and `cite` pay no
  startup cost. `unpdf` loads only when a PDF arrives.
- The CLI bundle keeps them external, so `dist/cli.mjs` stays near 0.45 MB (454,698 bytes at
  v0.2.0) and resolves them from the package's own `node_modules`.
- Cost: about 14 MB installed (defuddle stack 11.7 MB, `unpdf` 2.5 MB). pi-web-access already carries
  the same libraries.

## Considered Options

- **Readability, linkedom, turndown plus about 15 lines of custom rules**: smaller (5.8 MB) and
  faster, but it drops `<pre>` blocks without a `<code>` child and has no table rule
  (`docs/research/page-extraction-stack.md`). Rejected for a research tool where documentation pages
  matter.
- **Bundle everything into `dist/` for both front ends, keeping zero runtime dependencies**:
  rejected. `pi install git:...` clones the repo, so `dist/` would have to be committed on every
  release.
- **Write our own extractor**: rejected. Extraction quality is the product, and the measured stacks
  are a few hundred lines of integration.
- **Optional peer dependencies with an install hint**: rejected. npm installs optional dependencies
  anyway, so it adds a failure mode with no saving.

## Consequences

- `npm install` is larger: 27 packages for the defuddle stack, with no native addons.
- The `dependencies` must be exact-pinned and updated deliberately, because extraction output is
  user-visible.
- The network layer is Node's `node:http`/`node:https` with a connect-time address check, not
  `fetch`, so SSRF and byte-cap rules live in this package and tests use a local server.
