// Lets `node` run the TypeScript sources as-is: their .js import specifiers point
// at .ts files, which Vite/Vitest resolve but Node does not. Used only by smoke.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && specifier.endsWith(".js")) {
      const tsSpecifier = `${specifier.slice(0, -3)}.ts`;
      const resolved = new URL(tsSpecifier, context.parentURL);
      if (resolved.protocol === "file:" && existsSync(fileURLToPath(resolved))) {
        return nextResolve(tsSpecifier, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
