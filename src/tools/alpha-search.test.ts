import { afterEach, describe, expect, it, vi } from "vitest";
import { Value } from "typebox/value";
import { renderPapers } from "../render.js";
import registerExtension from "../index.js";
import { alphaSearchTool } from "./alpha-search.js";

const sampleResponse = [
  {
    link: "https://www.alphaxiv.org/paper/2501.12345",
    paperId: "2501.12345",
    title: "Gated attention for long-context models",
    snippet: "We study gating in attention.",
  },
  {
    link: "https://www.alphaxiv.org/abs/internal-id",
    paperId: "internal-id-42",
    title: "An alphaXiv-only preprint",
    snippet: "No arXiv id here.",
  },
];

function stubFetch(body: unknown = sampleResponse, status = 200) {
  const fetchMock = vi.fn(
    async (_input: string | URL | Request) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("alpha_search tool", () => {
  it("maps alphaXiv records to Papers and returns a schema-valid payload", async () => {
    const fetchMock = stubFetch();

    const result = await alphaSearchTool.execute("call-1", { query: "gated attention" });
    const payload = result.structuredContent;

    expect(Value.Check(alphaSearchTool.outputSchema, payload)).toBe(true);
    expect(payload.query).toBe("gated attention");
    expect(payload.errors).toEqual([]);
    expect(payload.results).toEqual([
      {
        title: "Gated attention for long-context models",
        url: "https://www.alphaxiv.org/paper/2501.12345",
        arxivId: "2501.12345",
        authors: [],
        abstract: "We study gating in attention.",
        providers: ["alphaxiv"],
      },
      {
        title: "An alphaXiv-only preprint",
        url: "https://www.alphaxiv.org/abs/internal-id",
        authors: [],
        abstract: "No arXiv id here.",
        providers: ["alphaxiv"],
      },
    ]);

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe("https://api.alphaxiv.org/search/v2/paper/fast");
    expect(url.searchParams.get("q")).toBe("gated attention");
    expect(url.searchParams.get("includePrivate")).toBe("false");
    expect(url.searchParams.get("mode")).toBe("semantic");
  });

  it("accepts every selectable mode", async () => {
    for (const mode of ["semantic", "keyword", "agentic", "both", "all"] as const) {
      const fetchMock = stubFetch();

      const result = await alphaSearchTool.execute("call-1", { query: "rag", mode });

      expect(Value.Check(alphaSearchTool.outputSchema, result.structuredContent)).toBe(true);
      expect(result.structuredContent.results).toHaveLength(2);
      expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("mode")).toBe(mode);
      vi.unstubAllGlobals();
    }
  });

  it("renders content from the same payload", async () => {
    stubFetch();

    const result = await alphaSearchTool.execute("call-1", { query: "rag" });

    expect(result.content[0].text).toBe(
      "Mode: semantic\n" +
        renderPapers(result.structuredContent.results, result.structuredContent.errors),
    );
    expect(result.content[0].text).toContain("### 1. Gated attention for long-context models");
    expect(result.content[0].text).toContain("URL: https://www.alphaxiv.org/paper/2501.12345");
  });

  it("shows the selected mode in the rendering without inventing result differences", async () => {
    stubFetch();
    const semantic = await alphaSearchTool.execute("call-1", { query: "rag", mode: "semantic" });
    stubFetch();
    const agentic = await alphaSearchTool.execute("call-2", { query: "rag", mode: "agentic" });

    expect(agentic.content[0].text).toContain("Mode: agentic");
    expect(agentic.content[0].text).not.toContain("Mode: semantic");
    expect(agentic.structuredContent.results).toEqual(semantic.structuredContent.results);
  });

  it("reports a fetch failure in errors with no results", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("alphaXiv offline");
      }),
    );

    const result = await alphaSearchTool.execute("call-1", { query: "rag" });

    expect(result.structuredContent).toEqual({
      query: "rag",
      results: [],
      errors: [{ provider: "alphaxiv", message: "alphaXiv offline" }],
    });
    expect(Value.Check(alphaSearchTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Mode: semantic\nError: [alphaxiv] alphaXiv offline");
  });

  it("reports an HTTP failure in errors with no results", async () => {
    stubFetch({ error: "no results" }, 503);

    const result = await alphaSearchTool.execute("call-1", { query: "rag" });

    expect(result.structuredContent.results).toEqual([]);
    expect(result.structuredContent.errors).toEqual([
      { provider: "alphaxiv", message: "alphaXiv 503" },
    ]);
    expect(Value.Check(alphaSearchTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.isError).toBe(true);
  });

  it("marks successful responses (including empty) as non-error", async () => {
    stubFetch();
    const ok = await alphaSearchTool.execute("call-1", { query: "rag" });
    expect(ok.isError).toBe(false);

    stubFetch([]);
    const empty = await alphaSearchTool.execute("call-2", { query: "rag" });
    expect(empty.structuredContent).toEqual({ query: "rag", results: [], errors: [] });
    expect(empty.isError).toBe(false);
  });

  it("routes total failure to CLI exit 1 and success to exit 0", async () => {
    const { runCli } = await import("../cli.js");
    const tools = (extra: object) =>
      ({
        search: undefined,
        detail: undefined,
        cite: undefined,
        snowball: undefined,
        download: undefined,
        hf: undefined,
        ...extra,
      }) as never;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("alphaXiv offline");
      }),
    );
    const failed = await runCli(["alpha", "rag"], tools({ alpha: alphaSearchTool }));
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("alphaXiv offline");

    stubFetch([]);
    const succeeded = await runCli(["alpha", "rag"], tools({ alpha: alphaSearchTool }));
    expect(succeeded.exitCode).toBe(0);
  });

  it("is registered by the extension", () => {
    const registered: string[] = [];
    registerExtension({
      registerTool: (tool: { name: string }) => registered.push(tool.name),
    } as never);

    expect(registered).toContain("alpha_search");
  });
});
