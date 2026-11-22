import { Type } from "typebox";
import { fetchGarudaDetail, formatGarudaDetail } from "../providers/garuda-detail.js";

export const garudaDetailTool = {
  name: "garuda_detail",
  label: "GARUDA Detail",
  description: "Fetch a GARUDA article detail page by numeric id or full URL. Returns title, authors, journal, abstract, DOI, PDF, original source.",
  promptSnippet: "Fetch full GARUDA article metadata (abstract, PDF, citation) by id or URL",
  parameters: Type.Object({
    garudaIdOrUrl: Type.String({ description: "Numeric GARUDA id (e.g. '3371289') or https://garuda.kemdiktisaintek.go.id/documents/detail/..." }),
  }),
  async execute(_toolCallId: string, params: { garudaIdOrUrl: string }) {
    const d = await fetchGarudaDetail(params.garudaIdOrUrl);
    return { content: [{ type: "text" as const, text: formatGarudaDetail(d) }], details: {} };
  },
};
