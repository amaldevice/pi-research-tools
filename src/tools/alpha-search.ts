import { Type, type Static } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { Paper, ProviderError } from "../types.js";
import { messageOf } from "../errors.js";
import { renderPapers } from "../render.js";
import { alphaxivSearch, type AlphaSearchMode } from "../providers/alphaxiv.js";

export const AlphaSearchPayload = Type.Object({
  query: Type.String(),
  results: Type.Array(Paper),
  errors: Type.Array(ProviderError),
});
export type AlphaSearchPayload = Static<typeof AlphaSearchPayload>;

export const alphaSearchTool = {
  name: "alpha_search",
  label: "AlphaXiv Search",
  description:
    "Search alphaXiv papers outside the academic_search fan-out. Modes semantic, keyword, agentic, " +
    "both and all are accepted and forwarded, but the keyless endpoint returns a single ranked list " +
    "for every mode, so mode does not change the result set. The endpoint is undocumented; a failure " +
    "is reported in errors and cannot degrade other searches. No API key needed.",
  promptSnippet: "Search alphaXiv papers directly (modes: semantic/keyword/agentic/both/all)",
  outputSchema: AlphaSearchPayload,
  parameters: Type.Object({
    query: Type.String({ description: "Search query" }),
    mode: Type.Optional(
      StringEnum(["semantic", "keyword", "agentic", "both", "all"] as const, {
        description: "Default 'semantic'; advisory on the keyless route.",
      }),
    ),
  }),
  async execute(_toolCallId: string, params: { query: string; mode?: AlphaSearchMode }) {
    const query = params.query;
    const mode = params.mode ?? "semantic";

    try {
      const results = await alphaxivSearch(query, { mode });
      const payload: AlphaSearchPayload = { query, results, errors: [] };
      return {
        content: [
          {
            type: "text" as const,
            text: `Mode: ${mode}\n` + renderPapers(results, payload.errors),
          },
        ],
        structuredContent: payload,
        isError: false,
        details: {},
      };
    } catch (error) {
      const message = messageOf(error);
      const errors = [{ provider: "alphaxiv", message }];
      const payload: AlphaSearchPayload = { query, results: [], errors };
      return {
        content: [{ type: "text" as const, text: `Mode: ${mode}\n` + renderPapers([], errors) }],
        structuredContent: payload,
        isError: true,
        details: {},
      };
    }
  },
};
