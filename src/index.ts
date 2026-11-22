import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { academicSearchTool } from "./tools/academic-search.js";
import { hfSearchTool } from "./tools/hf-search.js";
import { citeTool } from "./tools/cite.js";
import { garudaDetailTool } from "./tools/garuda-detail.js";
import { downloadPaperTool } from "./tools/download-paper.js";
import { alphaSearchTool } from "./tools/alpha-search.js";

export default function (pi: ExtensionAPI) {
  pi.registerTool(academicSearchTool);
  pi.registerTool(hfSearchTool);
  pi.registerTool(citeTool);
  pi.registerTool(alphaSearchTool);
  pi.registerTool(garudaDetailTool);
  pi.registerTool(downloadPaperTool);
}
