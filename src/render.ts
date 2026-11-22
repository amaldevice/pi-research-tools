import type { Paper, ProviderError } from "./types.js";

export interface RenderOptions {
  /** Maximum number of papers to render. Defaults to 10. */
  limit?: number;
}

/** The single rendering shared by every tool that returns Paper[]. */
export function renderPapers(papers: Paper[], errors: ProviderError[], opts: RenderOptions = {}): string {
  const lines: string[] = [];

  papers.slice(0, opts.limit ?? 10).forEach((paper, i) => {
    lines.push(`### ${i + 1}. ${paper.title}`);
    lines.push(`URL: ${paper.url}`);
    if (paper.abstract) {
      lines.push(`${paper.abstract}${paper.abstractTruncated ? " [truncated]" : ""}`);
    }
    lines.push("");
  });

  for (const error of errors) {
    lines.push(`Error: [${error.provider}] ${error.message}`);
  }

  return lines.join("\n").trim();
}
