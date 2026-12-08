import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { hfSearch, type HfSearchType } from "../providers/huggingface.js";
import { renderPapers } from "../render.js";
import { HfRepo, ProviderError, type Paper } from "../types.js";

const parameters = Type.Object({
  query: Type.String({ description: "Search query" }),
  type: Type.Optional(
    StringEnum(["model", "dataset", "space", "all"] as const, {
      description: "Artifact type to search. Default 'model'.",
    }),
  ),
  numResults: Type.Optional(Type.Number({ description: "Results per type. Default 10." })),
});

const outputSchema = Type.Object({
  query: Type.String(),
  type: Type.String(),
  results: Type.Array(HfRepo),
  errors: Type.Array(ProviderError),
});

interface HfSearchParams {
  query: string;
  type?: HfSearchType;
  numResults?: number;
}

/** HfRepo is not a Paper, so adapt it to the one renderer shared by every tool. */
function toPaper(repo: HfRepo): Paper {
  const details = [repo.type];
  if (repo.pipelineTag) details.push(`pipeline: ${repo.pipelineTag}`);
  if (repo.library) details.push(`library: ${repo.library}`);
  if (repo.license) details.push(`license: ${repo.license}`);
  if (repo.baseModel) details.push(`base model: ${repo.baseModel}`);
  if (repo.gated) details.push("Gated repository — not fetched");

  return {
    title: repo.id,
    url: `https://huggingface.co/${repo.id}`,
    authors: [],
    abstract: details.join(" · "),
    providers: ["huggingface"],
  };
}

export const hfSearchTool = {
  name: "hf_search",
  label: "HuggingFace Search",
  description:
    "Search HuggingFace models, datasets and spaces by topic. Harvests license and base model from " +
    "repo tags; gated repos are flagged and never fetched. Set HF_TOKEN for private/rate-limited access.",
  promptSnippet: "Search HuggingFace models, datasets and spaces by topic",
  parameters,
  outputSchema,
  async execute(_toolCallId: string, params: HfSearchParams) {
    const type = params.type ?? "model";
    const { results, errors } = await hfSearch(params.query, type, params.numResults ?? 10);
    const payload = { query: params.query, type, results, errors };
    const requested = type === "all" ? 3 : 1;
    const failed = errors.length;
    const isError = failed >= requested;

    return {
      content: [{ type: "text" as const, text: renderPapers(results.map(toPaper), errors) }],
      structuredContent: payload,
      isError,
      details: {},
    };
  },
};
