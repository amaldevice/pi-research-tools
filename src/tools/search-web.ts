import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { WEB_ENGINE_NAMES } from "../engines/registry.js";
import { renderWebSearch } from "../render.js";
import { searchWeb } from "../web-search.js";
import { WebSearchPayload, type RecencyFilter } from "../types.js";

export const searchWebTool = {
  name: "search_web",
  label: "Search Web",
  description:
    "Search the open web through web search Engines in order (default: Exa, Tavily, Parallel, " +
    "TinyFish, SearXNG, Exa MCP — currently registered: " +
    `${WEB_ENGINE_NAMES.join(", ")}; WEB_SEARCH_ENGINES replaces the order and membership; ` +
    "DuckDuckGo only when listed; a failed or empty Engine falls back to the next). " +
    "Returns a rendering marked as untrusted web data plus a structured payload naming the " +
    "Engine that answered. Results are web pages, not academic papers — use academic_search for papers.",
  promptSnippet:
    "Search the open web (Exa, then Tavily, then Parallel, then TinyFish) with an untrusted-data banner and structured payload",
  outputSchema: WebSearchPayload,
  parameters: Type.Object({
    query: Type.String({ description: "Search query" }),
    numResults: Type.Optional(
      Type.Number({ description: "Results to return (default 10, maximum 20)" }),
    ),
    engine: Type.Optional(
      StringEnum(["auto", ...WEB_ENGINE_NAMES] as const, {
        description: "'auto' asks the registered Engines in order; or one named Engine",
      }),
    ),
    domains: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "Only results from these sites (and their subdomains); scheme/www./path are stripped",
      }),
    ),
    excludeDomains: Type.Optional(
      Type.Array(Type.String(), {
        description: "Results from these sites (and subdomains) are excluded",
      }),
    ),
    recency: Type.Optional(
      StringEnum(["day", "week", "month", "year"] as const, {
        description: "Only results from the last day/week/month/year; undated results are kept",
      }),
    ),
  }),
  async execute(
    _toolCallId: string,
    params: {
      query: string;
      numResults?: number;
      engine?: string;
      domains?: string[];
      excludeDomains?: string[];
      recency?: RecencyFilter;
    },
    signal?: AbortSignal,
  ) {
    const { payload, isError } = await searchWeb({ ...params, signal });
    return {
      content: [{ type: "text" as const, text: renderWebSearch(payload) }],
      structuredContent: payload,
      isError,
      details: {},
    };
  },
};
