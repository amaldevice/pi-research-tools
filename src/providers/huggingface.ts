import type { HfRepo, ProviderError } from "../types.js";

export type HfRepoType = "model" | "dataset" | "space";
export type HfSearchType = HfRepoType | "all";

const SEGMENTS: Record<HfRepoType, string> = {
  model: "models",
  dataset: "datasets",
  space: "spaces",
};

/** Map a HuggingFace list response to HfRepo records. No rendering here. */
export function parseHfRepos(data: unknown, type: HfRepoType, limit: number): HfRepo[] {
  const items: unknown[] = Array.isArray(data) ? data : [];
  return items.slice(0, limit).map((entry) => {
    const item = entry as Record<string, unknown>;
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === "string")
      : [];
    const license = tags.find((tag) => tag.startsWith("license:"))?.slice("license:".length);
    const baseModel = tags
      .find((tag) => tag.startsWith("base_model:"))
      ?.slice("base_model:".length);

    return {
      id: typeof item.id === "string" ? item.id : "",
      type,
      ...(typeof item.downloads === "number" ? { downloads: item.downloads } : {}),
      ...(typeof item.likes === "number" ? { likes: item.likes } : {}),
      ...(typeof item.pipeline_tag === "string" ? { pipelineTag: item.pipeline_tag } : {}),
      ...(typeof item.library_name === "string" ? { library: item.library_name } : {}),
      ...(typeof item.lastModified === "string" ? { lastModified: item.lastModified } : {}),
      ...(license ? { license } : {}),
      ...(baseModel ? { baseModel } : {}),
      gated: Boolean(item.gated),
    };
  });
}

/** Search one HuggingFace artifact type. List responses only — gated repos are never fetched. */
export async function hfSearch(
  query: string,
  type: HfSearchType,
  numResults: number,
): Promise<{ results: HfRepo[]; errors: ProviderError[] }> {
  const requested: HfRepoType[] = type === "all" ? ["model", "dataset", "space"] : [type];
  const results: HfRepo[] = [];
  const errors: ProviderError[] = [];
  const token = process.env.HF_TOKEN;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  for (const repoType of requested) {
    try {
      const segment = SEGMENTS[repoType];
      const url = new URL(`https://huggingface.co/api/${segment}`);
      url.searchParams.set("search", query);
      url.searchParams.set("limit", String(numResults));

      const response = await fetch(url.toString(), { headers });
      if (!response.ok) throw new Error(`HuggingFace ${segment} ${response.status}`);
      results.push(...parseHfRepos(await response.json(), repoType, numResults));
    } catch (error) {
      errors.push({
        provider: `huggingface/${SEGMENTS[repoType]}`,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { results, errors };
}
