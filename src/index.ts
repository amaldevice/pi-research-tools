import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { academicSearch, runProvider, ACADEMIC_PROVIDERS } from "./search.js";
import { downloadArxivPdf } from "./providers/arxiv-pdf.js";
import { fetchGarudaDetail, formatGarudaDetail } from "./providers/garuda-detail.js";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "academic_search",
    label: "Academic Search",
    description:
      "Search academic papers. 'auto' fans out across arXiv (CS/physics/math), Semantic Scholar (citations), " +
      "OpenAlex (250M+ works), GARUDA (Indonesian journals), and IEEE Xplore, then merges and dedups results. " +
      "Or pick a single provider.",
    promptSnippet: "Search academic papers (arXiv, Semantic Scholar, OpenAlex, GARUDA, IEEE) with multi-source merge",
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      numResults: Type.Optional(Type.Number({ description: "Results to return (default 5)" })),
      provider: Type.Optional(
        StringEnum(["auto", ...ACADEMIC_PROVIDERS] as const, {
          description: "'auto' = fan out across all sources and merge; or a single provider",
        })
      ),
    }),
    async execute(_toolCallId, params) {
      const num = params.numResults ?? 5;
      const result =
        params.provider && params.provider !== "auto"
          ? await runProvider(params.provider, params.query, num).catch(
              (e): { provider: string; query: string; results: never[]; error: string } => ({
                provider: params.provider!,
                query: params.query,
                results: [],
                error: String(e?.message ?? e),
              })
            )
          : await academicSearch(params.query, num);

      const lines: string[] = [];
      if (result.answer) lines.push(`**Answer:** ${result.answer}\n`);
      lines.push(`Source: ${result.provider} | Query: "${result.query}"\n`);
      if (result.error && result.results.length === 0) lines.push(`Error: ${result.error}`);
      else if (result.error) lines.push(`Note: ${result.error}\n`);
      result.results.forEach((r, i) => {
        lines.push(`### ${i + 1}. ${r.title}`);
        lines.push(`URL: ${r.url}`);
        if (r.publishedAt) lines.push(`Published: ${r.publishedAt}`);
        lines.push(`${r.snippet}\n`);
      });
      return { content: [{ type: "text", text: lines.join("\n") }], details: {} };
    },
  });

  pi.registerTool({
    name: "garuda_detail",
    label: "GARUDA Detail",
    description: "Fetch a GARUDA article detail page by numeric id or full URL. Returns title, authors, journal, abstract, DOI, PDF, original source.",
    promptSnippet: "Fetch full GARUDA article metadata (abstract, PDF, citation) by id or URL",
    parameters: Type.Object({
      garudaIdOrUrl: Type.String({ description: "Numeric GARUDA id (e.g. '3371289') or https://garuda.kemdiktisaintek.go.id/documents/detail/..." }),
    }),
    async execute(_toolCallId, params) {
      const d = await fetchGarudaDetail(params.garudaIdOrUrl);
      return { content: [{ type: "text", text: formatGarudaDetail(d) }], details: {} };
    },
  });

  pi.registerTool({
    name: "download_paper",
    label: "Download arXiv Paper",
    description: "Download an arXiv paper as PDF to ~/Downloads/arxiv/. Accepts arXiv ID (e.g. '2301.12345') or full URL.",
    promptSnippet: "Download an arXiv paper PDF to ~/Downloads/arxiv/",
    parameters: Type.Object({
      paperId: Type.String({ description: "arXiv ID (e.g. '2301.12345') or full arXiv URL" }),
    }),
    async execute(_toolCallId, params) {
      const result = await downloadArxivPdf(params.paperId);
      if (!result.success) {
        return { content: [{ type: "text", text: `Error: ${result.error}` }], details: {} };
      }
      return { content: [{ type: "text", text: `Downloaded to: ${result.path}` }], details: {} };
    },
  });
}
