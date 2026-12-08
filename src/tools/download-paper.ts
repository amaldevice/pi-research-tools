import { Type } from "typebox";
import { downloadArxivPdf } from "../providers/arxiv-pdf.js";

export const downloadPaperTool = {
  name: "download_paper",
  label: "Download arXiv Paper",
  description:
    "Download an arXiv paper as PDF to ~/Downloads/arxiv/. Accepts arXiv ID (e.g. '2301.12345') or full URL.",
  promptSnippet: "Download an arXiv paper PDF to ~/Downloads/arxiv/",
  parameters: Type.Object({
    paperId: Type.String({ description: "arXiv ID (e.g. '2301.12345') or full arXiv URL" }),
  }),
  async execute(_toolCallId: string, params: { paperId: string }) {
    const result = await downloadArxivPdf(params.paperId);
    if (!result.success) {
      return {
        content: [{ type: "text" as const, text: `Error: ${result.error}` }],
        isError: true as const,
        details: {},
      };
    }
    return {
      content: [{ type: "text" as const, text: `Downloaded to: ${result.path}` }],
      isError: false as const,
      details: {},
    };
  },
};
