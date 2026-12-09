# Releasing

A release is one version bump, one npm publish, and one GitHub release carrying the tarball. Run the steps in order from a clean `master`.

## One-time setup

1. Create an account at npmjs.com and enable two-factor authentication.
2. Run `npm login`. Done when `npm whoami` prints your username.

## Each release

1. `git checkout master && git pull && npm ci && npm run check`. Done when every check passes.
2. Run the MCP footprint measurement (`node scripts/measure-mcp-footprint.mjs`, plus spawn the built `dist/cli.mjs mcp`, answer one `tools/list`, then sample RSS/CPU with `ps` before and after one page fetch and one `deep_research`) and compare with the targets in ADR 0008: idle RSS at most 64 MiB, at most 180 MiB after use, first `tools/list` within 150 ms, idle CPU at most 0.5% over 60 seconds. If a target is missed, fix the target in ADR 0008 first, then the test.
3. `npm version patch` (or `minor`, `major`). It edits `package.json`, commits, and tags `vX.Y.Z`. Then `git push --follow-tags`.
4. `npm publish`. The `prepack` script builds `dist/cli.mjs` first. Enter the one-time password when asked. Done when `npm view pi-research-tools version` prints the new version.
5. Attach the tarball under a fixed name, so the README's `releases/latest/download/` link keeps working:
   ```bash
   npm pack --pack-destination /tmp/rel
   cp /tmp/rel/pi-research-tools-*.tgz /tmp/rel/pi-research-tools.tgz
   gh release create vX.Y.Z /tmp/rel/pi-research-tools.tgz --generate-notes
   ```
   Done when `curl -sIL https://github.com/amaldevice/pi-research-tools/releases/latest/download/pi-research-tools.tgz` ends in `HTTP/2 200`.
6. Install from each channel in a scratch directory: `npm install -g pi-research-tools` (with `--prefix <tmp>`), then `pi -e npm:pi-research-tools`. Done when `pi-research --help` runs and pi lists the tools.

## Publish from CI instead

npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) lets a GitHub Actions workflow publish with no stored token. It needs npm CLI 11.5.1 or newer and Node 22.14 or newer. Configure the publisher under the package's settings on npmjs.com after the first manual publish: user `amaldevice`, repository `pi-research-tools`, and the workflow filename.
