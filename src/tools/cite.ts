import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";

const formats = ["apa", "ieee", "vancouver", "chicago", "harvard", "bibtex", "ris", "csl-json"] as const;
type CiteFormat = (typeof formats)[number];

/** doi.org selects the format from Accept; bibtex/ris/csl-json are not CSL styles. */
function acceptFor(format: CiteFormat): string {
  switch (format) {
    case "bibtex":
      return "application/x-bibtex";
    case "ris":
      return "application/x-research-info-systems";
    case "csl-json":
      return "application/vnd.citationstyles.csl+json";
    default:
      return `text/x-bibliography; style=${format}; locale=en-US`;
  }
}

/** Accept a bare DOI or a doi.org/doi: URL, then encode it as one path segment. */
function doiUrl(id: string): string {
  const bare = id.trim().replace(/^(?:(?:https?:\/\/)?(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
  return `https://doi.org/${encodeURIComponent(bare)}`;
}

function fail(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
    details: {},
  };
}

export const citeTool = {
  name: "cite",
  label: "Cite",
  description:
    "Format a DOI as a ready-to-paste citation via DOI content negotiation. Supports APA, IEEE, " +
    "Vancouver, Chicago, Harvard, BibTeX, RIS, and CSL-JSON. Works for Crossref, DataCite, and Zenodo DOIs.",
  promptSnippet: "Format a DOI in APA, IEEE, Vancouver, Chicago, Harvard, BibTeX, RIS, or CSL-JSON",
  parameters: Type.Object({
    id: Type.String({ description: "Bare DOI, https://doi.org/ URL, or doi: URL" }),
    format: StringEnum(formats, { description: "Citation style or interchange format" }),
  }),
  outputSchema: Type.Object({
    id: Type.String(),
    format: Type.String(),
    citation: Type.String({ description: "Ready to paste. Formatting artifacts are not cleaned up." }),
  }),
  async execute(_toolCallId: string, params: { id: string; format: CiteFormat }) {
    const { id, format } = params;
    let response: Response;
    try {
      response = await fetch(doiUrl(id), { headers: { Accept: acceptFor(format) } });
    } catch (error) {
      return fail(`Error: could not resolve DOI ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      return fail(`Error: could not resolve DOI ${id} (${response.status} ${response.statusText})`);
    }
    const citation = await response.text();
    return {
      content: [{ type: "text" as const, text: citation }],
      structuredContent: { id, format, citation },
      isError: false,
      details: {},
    };
  },
};
