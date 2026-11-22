import type { Paper, ProviderError } from "./types.js";
import { renderErrors } from "./errors.js";

/** The single rendering shared by every tool that returns Paper[]. */
export function renderPapers(papers: Paper[], errors: ProviderError[]): string {
  const lines: string[] = [];

  papers.slice(0, 10).forEach((paper, i) => {
    lines.push(`### ${i + 1}. ${paper.title}`);
    lines.push(`URL: ${paper.url}`);
    if (paper.abstract) {
      lines.push(`${paper.abstract}${paper.abstractTruncated ? " [truncated]" : ""}`);
    }
    lines.push("");
  });

  lines.push(...renderErrors(errors));

  return lines.join("\n").trim();
}
