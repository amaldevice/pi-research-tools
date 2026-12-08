import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import {
  academicSearch,
  ACADEMIC_PROVIDERS,
  gradeFanout,
  type AcademicProvider,
} from "../search.js";
import { renderPapers } from "../render.js";
import { AcademicSearchPayload } from "../types.js";

export const academicSearchTool = {
  name: "academic_search",
  label: "Academic Search",
  description:
    "Search academic papers. 'auto' fans out across arXiv (CS/physics/math), Semantic Scholar (citations), " +
    "OpenAlex (250M+ works), Crossref (bibliographic metadata), GARUDA (Indonesian journals), and IEEE Xplore, " +
    "then merges and dedups results. Or pick a single provider.",
  promptSnippet:
    "Search academic papers (arXiv, Semantic Scholar, OpenAlex, Crossref, GARUDA, IEEE) with multi-provider merge",
  outputSchema: AcademicSearchPayload,
  parameters: Type.Object({
    query: Type.String({ description: "Search query" }),
    numResults: Type.Optional(Type.Number({ description: "Results to return (default 5)" })),
    provider: Type.Optional(
      StringEnum(["auto", ...ACADEMIC_PROVIDERS] as const, {
        description: "'auto' = fan out across all providers and merge; or a single provider",
      }),
    ),
  }),
  async execute(
    _toolCallId: string,
    params: { query: string; numResults?: number; provider?: "auto" | AcademicProvider },
    signal?: AbortSignal,
  ) {
    const payload = await academicSearch(params.query, params.numResults ?? 5, params.provider, {
      signal,
    });
    const { isError } = gradeFanout(payload, params.provider);
    const warning =
      !isError && payload.errors.length > 0
        ? `Warning: ${payload.errors.length} provider(s) failed; results may be incomplete.\n`
        : "";
    return {
      content: [
        { type: "text" as const, text: warning + renderPapers(payload.results, payload.errors) },
      ],
      structuredContent: payload,
      isError,
      details: {},
    };
  },
};
