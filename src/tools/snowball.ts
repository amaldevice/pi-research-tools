import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import type { Paper, ProviderError } from "../types.js";
import { Paper as PaperSchema } from "../types.js";
import { renderPapers } from "../render.js";
import { parseOpenAlexResponse } from "../providers/openalex.js";

type Direction = "backward" | "forward" | "both";

/** Accept a bare DOI or a doi.org/doi: URL. */
function bareDoi(id: string): string {
  return id.trim().replace(/^(?:(?:https?:\/\/)?(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
}

function clean(value: string): string {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
    details: {},
  };
}

/** Crossref reference entries are partial records; a string may arrive as a one-item array. */
function firstText(value: unknown): string {
  if (Array.isArray(value)) return firstText(value[0]);
  return typeof value === "string" ? value : "";
}

/** Render both edges without hiding the Crossref DOI gap. */
function renderSnowball(
  seed: Paper,
  references: Paper[],
  citations: Paper[],
  errors: ProviderError[],
  direction: Direction,
  withDoi: number,
  totalReferences: number
): string {
  const lines: string[] = [`Seed: ${seed.title}`];

  if (direction !== "forward") {
    lines.push(`References: ${withDoi}/${totalReferences} carry a DOI`);
    const backward = renderPapers(references, []);
    if (backward) lines.push("Backward references (Crossref):", backward);
  }
  const forward = renderPapers(citations, []);
  if (direction !== "backward" && forward) lines.push("Forward citations (OpenAlex):", forward);

  for (const error of errors) lines.push(`Error: [${error.provider}] ${error.message}`);
  return lines.join("\n").trim();
}

/** Map one Crossref reference entry to a Paper. Entries with no DOI are kept, not dropped. */
function crossrefReferenceToPaper(entry: any): Paper {
  const doi = bareDoi(firstText(entry?.DOI));
  const author = entry?.author;
  const authors: string[] = Array.isArray(author)
    ? author
        .map((a: any) =>
          clean([firstText(a?.given), firstText(a?.family)].filter(Boolean).join(" ")) ||
          clean(firstText(a?.name))
        )
        .filter(Boolean)
    : [clean(firstText(author))].filter(Boolean);
  const title =
    clean(
      firstText(entry?.["article-title"]) ||
        firstText(entry?.title) ||
        firstText(entry?.["volume-title"]) ||
        firstText(entry?.unstructured)
    ) || "(untitled reference)";
  const venue = clean(firstText(entry?.["journal-title"]) || firstText(entry?.["container-title"]));
  const yearRaw = entry?.year;
  const year = typeof yearRaw === "number" ? yearRaw : Number.parseInt(String(yearRaw ?? ""), 10);

  return {
    title,
    url: doi ? `https://doi.org/${doi}` : "",
    ...(doi ? { doi } : {}),
    authors,
    ...(venue ? { venue } : {}),
    ...(Number.isFinite(year) ? { year } : {}),
    providers: ["crossref"],
  };
}

/** Map the Crossref work that carries the seed to a Paper. */
function crossrefWorkToPaper(work: any): Paper {
  const doi = bareDoi(String(work?.DOI ?? ""));
  const authors: string[] = (work?.author ?? [])
    .map((a: any) => clean([a?.given, a?.family].filter(Boolean).join(" ")))
    .filter(Boolean);
  const year = work?.published?.["date-parts"]?.[0]?.[0] ?? work?.issued?.["date-parts"]?.[0]?.[0];
  const venue = clean(String(work?.["container-title"]?.[0] ?? ""));
  return {
    title: clean(String(work?.title?.[0] ?? "")),
    url: doi ? `https://doi.org/${doi}` : String(work?.URL ?? ""),
    ...(doi ? { doi } : {}),
    authors,
    ...(venue ? { venue } : {}),
    ...(typeof year === "number" ? { year } : {}),
    providers: ["crossref"],
  };
}

export const snowballTool = {
  name: "snowball",
  label: "Snowball",
  description:
    "Walk from a seed DOI to the works it builds on and the works that cite it. Backward references " +
    "come from Crossref (many have no DOI and are kept as records); forward citations come from " +
    "OpenAlex. Direction limits which side is walked.",
  promptSnippet: "Snowball a seed DOI into its references (Crossref) and citations (OpenAlex)",
  parameters: Type.Object({
    id: Type.String({ description: "Seed DOI, bare or as a https://doi.org/ / doi: URL" }),
    direction: Type.Optional(
      StringEnum(["backward", "forward", "both"] as const, { description: "Default 'both'." })
    ),
    numResults: Type.Optional(Type.Number({ description: "Per direction. Default 10." })),
  }),
  outputSchema: Type.Object({
    seed: PaperSchema,
    references: Type.Array(PaperSchema, { description: "Backward. Crossref message.reference[]." }),
    citations: Type.Array(PaperSchema, { description: "Forward. OpenAlex filter=cites:{W-id}." }),
    errors: Type.Array(Type.Object({ provider: Type.String(), message: Type.String() })),
  }),
  async execute(
    _toolCallId: string,
    params: { id: string; direction?: Direction; numResults?: number }
  ) {
    const doi = bareDoi(params.id);
    if (!doi) return fail(`Error: could not resolve seed '${params.id}': no DOI found`);

    const direction: Direction = params.direction ?? "both";
    const numResults = params.numResults ?? 10;
    const errors: ProviderError[] = [];

    const crossrefUrl = new URL(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    const mailto = process.env.CROSSREF_MAILTO;
    if (mailto) crossrefUrl.searchParams.set("mailto", mailto);

    let work: any;
    try {
      const res = await fetch(crossrefUrl.toString(), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error(`Crossref ${res.status}`);
      work = (await res.json())?.message;
      if (!work) throw new Error("Crossref returned no work");
    } catch (error) {
      return fail(`Error: could not resolve seed '${params.id}': ${errorText(error)}`);
    }

    const seed = crossrefWorkToPaper(work);

    // Backward edge: Crossref's reference[] is partial; most entries carry no DOI.
    const rawReferences: any[] = Array.isArray(work.reference) ? work.reference : [];
    const references =
      direction === "forward"
        ? []
        : rawReferences.slice(0, numResults).map(crossrefReferenceToPaper);
    // Count the whole Crossref list, not just the numResults slice, so paging cannot hide the gap.
    const withDoi = rawReferences.filter((entry) => Boolean(bareDoi(firstText(entry?.DOI)))).length;

    // Forward edge needs the OpenAlex work id for this DOI, then the cites: filter.
    let citations: Paper[] = [];
    if (direction !== "backward") {
      const apiKey = process.env.OPENALEX_API_KEY;
      try {
        const oaUrl = new URL(`https://api.openalex.org/works/https://doi.org/${doi}`);
        oaUrl.searchParams.set("select", "id,doi,cited_by_count,cited_by_api_url");
        if (apiKey) oaUrl.searchParams.set("api_key", apiKey);
        const res = await fetch(oaUrl.toString(), {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) throw new Error(`OpenAlex ${res.status}`);
        const id: unknown = (await res.json())?.id;
        if (typeof id !== "string") throw new Error(`OpenAlex has no work id for ${doi}`);

        const citeUrl = new URL("https://api.openalex.org/works");
        citeUrl.searchParams.set("filter", `cites:${id.replace(/^https:\/\/openalex\.org\//, "")}`);
        citeUrl.searchParams.set("per_page", String(numResults));
        if (apiKey) citeUrl.searchParams.set("api_key", apiKey);
        const citeRes = await fetch(citeUrl.toString(), {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(6000),
        });
        if (!citeRes.ok) throw new Error(`OpenAlex ${citeRes.status}`);
        citations = parseOpenAlexResponse(await citeRes.json(), numResults);
      } catch (error) {
        errors.push({ provider: "openalex", message: errorText(error) });
      }
    }

    return {
      content: [
        {
          type: "text" as const,
          text: renderSnowball(seed, references, citations, errors, direction, withDoi, rawReferences.length),
        },
      ],
      structuredContent: { seed, references, citations, errors },
      isError: false,
      details: {},
    };
  },
};
