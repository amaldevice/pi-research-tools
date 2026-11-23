#!/usr/bin/env node
// Dynamic imports: registerHooks must run before the CLI module graph is linked,
// otherwise the .js -> .ts specifier rewrite is not in place yet.
await import("../scripts/register-ts.mjs");
await import("../src/cli-main.ts");
