import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadPaperTool } from "./download-paper.js";
import registerExtension from "../index.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("download_paper tool", () => {
  it("reports a missing arXiv paper from the stubbed fetch response", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.content[0].text).toBe("Error: arXiv 404: paper not found");
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "download_paper")).toBe(downloadPaperTool);
  });
});
