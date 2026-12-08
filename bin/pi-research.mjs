#!/usr/bin/env node
// Installed package: run the bundle, which needs no TypeScript support.
// Clone without a build: fall back to the TypeScript sources.
// Dynamic imports: registerHooks must run before the CLI module graph is linked,
// otherwise the .js -> .ts specifier rewrite is not in place yet.
import { existsSync } from "node:fs";

const bundle = new URL("../dist/cli.mjs", import.meta.url);

if (existsSync(bundle)) {
  await import(bundle.href);
} else {
  await import("../scripts/register-ts.mjs");
  await import("../src/cli-main.ts");
}
