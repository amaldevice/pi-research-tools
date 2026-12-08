import { afterEach, describe, expect, it, vi } from "vitest";
import { Value } from "typebox/value";
import { renderPapers } from "../render.js";
import { hfSearchTool } from "./hf-search.js";
import registerExtension from "../index.js";

const modelItem = {
  id: "Qwen/Qwen3.8-27B",
  downloads: 2383,
  likes: 941,
  pipeline_tag: "image-text-to-text",
  library_name: "peft",
  lastModified: "2026-11-21T04:31:16.000Z",
  tags: ["license:apache-2.0", "base_model:Qwen/Qwen3.8-27B"],
  gated: false,
};

function stubFetch(handler: (url: string) => Response) {
  const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) =>
    handler(String(input)),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("hf_search tool", () => {
  it("defaults to models and returns mapped HfRepo records validated by the output schema", async () => {
    const fetchMock = stubFetch(() => json([modelItem]));

    const result = await hfSearchTool.execute("call-1", { query: "Qwen3" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://huggingface.co/api/models?search=Qwen3&limit=10",
    );
    expect(result.structuredContent).toEqual({
      query: "Qwen3",
      type: "model",
      results: [
        {
          id: "Qwen/Qwen3.8-27B",
          type: "model",
          downloads: 2383,
          likes: 941,
          pipelineTag: "image-text-to-text",
          library: "peft",
          lastModified: "2026-11-21T04:31:16.000Z",
          license: "apache-2.0",
          baseModel: "Qwen/Qwen3.8-27B",
          gated: false,
        },
      ],
      errors: [],
    });
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);

    const expectedPaper = {
      title: "Qwen/Qwen3.8-27B",
      url: "https://huggingface.co/Qwen/Qwen3.8-27B",
      authors: [],
      abstract:
        "model · pipeline: image-text-to-text · library: peft · license: apache-2.0 · base model: Qwen/Qwen3.8-27B",
      providers: ["huggingface"],
    };
    expect(result.content[0].text).toBe(renderPapers([expectedPaper], []));
  });

  it.each([
    ["dataset", "datasets"],
    ["space", "spaces"],
  ] as const)("selects the %s endpoint and honours numResults", async (type, segment) => {
    const fetchMock = stubFetch(() => json([]));

    const result = await hfSearchTool.execute("call-1", { query: "rag", type, numResults: 3 });

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `https://huggingface.co/api/${segment}?search=rag&limit=3`,
    );
    expect(result.structuredContent.type).toBe(type);
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("queries all three artifact types and combines their results", async () => {
    const fetchMock = stubFetch((url) => {
      if (url.includes("/api/models?")) return json([modelItem]);
      if (url.includes("/api/datasets?")) return json([{ id: "org/wiki-dataset", downloads: 12 }]);
      return json([{ id: "org/demo-space", likes: 4 }]);
    });

    const result = await hfSearchTool.execute("call-1", { query: "qwen", type: "all" });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.structuredContent.results.map((repo) => [repo.id, repo.type])).toEqual([
      ["Qwen/Qwen3.8-27B", "model"],
      ["org/wiki-dataset", "dataset"],
      ["org/demo-space", "space"],
    ]);
    expect(result.structuredContent.type).toBe("all");
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("flags gated repos and never fetches their details", async () => {
    const fetchMock = stubFetch(() =>
      json([
        { id: "meta/gated-auto", gated: "auto" },
        { id: "meta/gated-manual", gated: "manual" },
        { id: "meta/gated-object", gated: { url: "https://huggingface.co/meta/gated-object" } },
        { id: "org/open", gated: false },
      ]),
    );

    const result = await hfSearchTool.execute("call-1", { query: "llm" });

    expect(result.structuredContent.results.map((repo) => repo.gated)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "https://huggingface.co/api/models?search=llm&limit=10",
    ]);
    expect(result.content[0].text).toContain("meta/gated-auto");
    expect(result.content[0].text).toContain("Gated repository — not fetched");
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("sends a bearer token when HF_TOKEN is set", async () => {
    vi.stubEnv("HF_TOKEN", "hf_test_token");
    const fetchMock = stubFetch(() => json([]));

    await hfSearchTool.execute("call-1", { query: "qwen" });

    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: "Bearer hf_test_token",
    });
  });

  it("works without a token", async () => {
    vi.stubEnv("HF_TOKEN", undefined);
    const fetchMock = stubFetch(() => json([modelItem]));

    const result = await hfSearchTool.execute("call-1", { query: "qwen" });

    expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty("Authorization");
    expect(result.structuredContent.results).toHaveLength(1);
    expect(result.structuredContent.errors).toEqual([]);
  });

  it("captures a failing endpoint without dropping the other artifacts", async () => {
    stubFetch((url) => {
      if (url.includes("/api/datasets?")) return new Response("boom", { status: 503 });
      if (url.includes("/api/models?")) return json([modelItem]);
      return json([{ id: "org/demo-space" }]);
    });

    const result = await hfSearchTool.execute("call-1", { query: "qwen", type: "all" });

    expect(result.structuredContent.results.map((repo) => repo.id)).toEqual([
      "Qwen/Qwen3.8-27B",
      "org/demo-space",
    ]);
    expect(result.structuredContent.errors).toEqual([
      { provider: "huggingface/datasets", message: "HuggingFace datasets 503" },
    ]);
    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain(
      "Error: [huggingface/datasets] HuggingFace datasets 503",
    );
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("marks a single-type total failure as an error", async () => {
    stubFetch(() => {
      throw new Error("offline");
    });

    const result = await hfSearchTool.execute("call-1", { query: "qwen" });

    expect(result.structuredContent).toEqual({
      query: "qwen",
      type: "model",
      results: [],
      errors: [{ provider: "huggingface/models", message: "offline" }],
    });
    expect(result.isError).toBe(true);
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("marks type:all all-fail as an error with every endpoint reported", async () => {
    stubFetch(() => {
      throw new Error("offline");
    });

    const result = await hfSearchTool.execute("call-1", { query: "qwen", type: "all" });

    expect(result.structuredContent.results).toEqual([]);
    expect(result.structuredContent.errors).toEqual([
      { provider: "huggingface/models", message: "offline" },
      { provider: "huggingface/datasets", message: "offline" },
      { provider: "huggingface/spaces", message: "offline" },
    ]);
    expect(result.isError).toBe(true);
    expect(Value.Check(hfSearchTool.outputSchema, result.structuredContent)).toBe(true);
  });

  it("keeps successful-empty responses as non-errors", async () => {
    stubFetch(() => json([]));

    const single = await hfSearchTool.execute("call-1", { query: "qwen" });
    expect(single.structuredContent).toEqual({
      query: "qwen",
      type: "model",
      results: [],
      errors: [],
    });
    expect(single.isError).toBe(false);

    const all = await hfSearchTool.execute("call-2", { query: "qwen", type: "all" });
    expect(all.structuredContent.errors).toEqual([]);
    expect(all.structuredContent.results).toEqual([]);
    expect(all.isError).toBe(false);
  });

  it("routes total failure to CLI exit 1 and partial/empty to exit 0", async () => {
    const { runCli } = await import("../cli.js");
    const tools = (extra: object) =>
      ({
        search: undefined,
        detail: undefined,
        cite: undefined,
        snowball: undefined,
        download: undefined,
        alpha: undefined,
        ...extra,
      }) as never;

    stubFetch(() => {
      throw new Error("offline");
    });
    const total = await runCli(["hf", "qwen"], tools({ hf: hfSearchTool }));
    expect(total.exitCode).toBe(1);
    expect(total.stdout).toBe("");

    stubFetch((url) => {
      if (url.includes("/api/datasets?")) return new Response("boom", { status: 503 });
      if (url.includes("/api/models?")) return json([modelItem]);
      return json([{ id: "org/demo-space" }]);
    });
    const partial = await runCli(["hf", "qwen", "--type", "all"], tools({ hf: hfSearchTool }));
    expect(partial.exitCode).toBe(0);
    expect(partial.stdout).toContain("Qwen/Qwen3.8-27B");

    stubFetch(() => json([]));
    const empty = await runCli(["hf", "qwen"], tools({ hf: hfSearchTool }));
    expect(empty.exitCode).toBe(0);
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "hf_search")).toBe(hfSearchTool);
  });
});
