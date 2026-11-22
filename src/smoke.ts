/**
 * Manual live check: call each fan-out provider once with a fixed query.
 * Not imported by tests and not run by `npm test` — it uses the network.
 */
import { messageOf } from "./errors.js";
import { callProvider, SMOKE_PROVIDERS } from "./providers/registry.js";

const QUERY = "retrieval augmented generation";

let failed = 0;
for (const name of SMOKE_PROVIDERS) {
  try {
    const papers = await callProvider(name, QUERY, 1);
    console.log(`${name}: ok (${papers.length} paper${papers.length === 1 ? "" : "s"})`);
  } catch (error) {
    failed += 1;
    console.error(`${name}: FAIL ${messageOf(error)}`);
  }
}

if (failed > 0) {
  console.error(`${failed} of ${SMOKE_PROVIDERS.length} providers failed`);
  process.exitCode = 1;
}
