// Bundles the CLI into dist/cli.mjs so it runs on plain Node from node_modules,
// where Node refuses to strip types from .ts files.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const shim = fileURLToPath(new URL("./pi-ai-shim.ts", import.meta.url));

await build({
  entryPoints: [fileURLToPath(new URL("../src/cli-main.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("../dist/cli.mjs", import.meta.url)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "@earendil-works/pi-ai": shim },
  // Fetch extraction deps stay external (ADR 0005): resolved from node_modules at runtime.
  external: ["unpdf"],
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "info",
});
