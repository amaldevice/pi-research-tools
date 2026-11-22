import { afterEach, describe, expect, it, vi } from "vitest";
import { academicSearchTool } from "./academic-search.js";
import registerExtension from "../index.js";

const arxivFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/2301.12345v1</id>
    <title>Retrieval Augmented Generation</title>
    <summary>A short abstract about retrieval.</summary>
    <published>2023-01-10T00:00:00Z</published>
    <author><name>Patrick Lewis</name></author>
    <link href="http://arxiv.org/pdf/2301.12345v1" title="pdf" />
  </entry>
</feed>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("academic_search tool", () => {
  it("searches one provider and renders its results from a stubbed fetch", async () => {
    const fetchMock = vi.fn(async () => new Response(arxivFeed, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await academicSearchTool.execute("call-1", {
      query: "rag",
      numResults: 5,
      provider: "arxiv",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const text = result.content[0].text;
    expect(text).toContain('Source: arxiv | Query: "rag"');
    expect(text).toContain("### 1. Retrieval Augmented Generation");
    expect(text).toContain("URL: http://arxiv.org/abs/2301.12345v1");
    expect(text).toContain("A short abstract about retrieval.");
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "academic_search")).toBe(academicSearchTool);
  });
});
