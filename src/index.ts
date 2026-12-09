import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { academicSearchTool } from "./tools/academic-search.js";
import { paperDetailTool } from "./tools/paper-detail.js";
import { downloadPaperTool } from "./tools/download-paper.js";
import { citeTool } from "./tools/cite.js";
import { alphaSearchTool } from "./tools/alpha-search.js";
import { hfSearchTool } from "./tools/hf-search.js";
import { snowballTool } from "./tools/snowball.js";
import { fetchPageTool } from "./tools/fetch-page.js";
import { searchWebTool } from "./tools/search-web.js";
import { deepResearchTool } from "./tools/deep-research.js";
import { createResearchToolsPointer } from "./tools/research-tools.js";

export default function (pi: ExtensionAPI) {
  pi.registerTool(academicSearchTool);
  pi.registerTool(paperDetailTool);
  pi.registerTool(downloadPaperTool);
  pi.registerTool(citeTool);
  pi.registerTool(alphaSearchTool);
  pi.registerTool(hfSearchTool);
  pi.registerTool(snowballTool);
  pi.registerTool(fetchPageTool);
  pi.registerTool(searchWebTool);
  pi.registerTool(deepResearchTool);
  pi.registerTool(createResearchToolsPointer(() => pi.getAllTools?.() ?? []));
}
