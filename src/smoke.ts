/**
 * Manual live check: call each fan-out provider once with a fixed query.
 * Not imported by tests and not run by `npm test` — it uses the network.
 */
import { messageOf } from "./errors.js";
import { arxivSearch } from "./providers/arxiv.js";
import { crossrefSearch } from "./providers/crossref.js";
import { openalexSearch } from "./providers/openalex.js";
import { semanticScholarSearch } from "./providers/semantic-scholar.js";
import { garudaSearch } from "./providers/garuda.js";
import { ieeeSearch } from "./providers/ieee.js";

const QUERY = "retrieval augmented generation";

const checks: Array<[string, () => Promise<{ length: number }>]> = [
  ["arxiv", () => arxivSearch(QUERY, { numResults: 1 })],
  ["semantic-scholar", () => semanticScholarSearch(QUERY, { numResults: 1 })],
  ["openalex", () => openalexSearch(QUERY, { numResults: 1 })],
  ["crossref", () => crossrefSearch(QUERY, { numResults: 1 })],
  ["garuda", () => garudaSearch(QUERY, { numResults: 1 })],
  ["ieee", () => ieeeSearch(QUERY, { numResults: 1 })],
];

let failed = 0;
for (const [name, run] of checks) {
  try {
    const papers = await run();
    console.log(`${name}: ok (${papers.length} paper${papers.length === 1 ? "" : "s"})`);
  } catch (error) {
    failed += 1;
    console.error(`${name}: FAIL ${messageOf(error)}`);
  }
}

if (failed > 0) {
  console.error(`${failed} of ${checks.length} providers failed`);
  process.exitCode = 1;
}
