import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadPaperTool } from "./download-paper.js";
import registerExtension from "../index.js";

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
}));

import { mkdir, writeFile } from "node:fs/promises";

const pdfResponse = () =>
  new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
    status: 200,
    headers: { "content-type": "application/pdf" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("download_paper tool", () => {
  it("reports a missing arXiv paper from the stubbed fetch response", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.content[0].text).toBe("Error: arXiv 404: paper not found");
  });

  it("marks HTTP failures as a tool error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(result.content[0].text).toBe("Error: arXiv 404: paper not found");
    expect(result.isError).toBe(true);
  });

  it("marks content-validation failures as a tool error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>not a pdf</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      ),
    );

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(result.content[0].text).toBe("Error: Unexpected content type: text/html");
    expect(result.isError).toBe(true);
  });

  it("marks network failures as a tool error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("socket hang up");
      }),
    );

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(result.content[0].text).toBe("Error: socket hang up");
    expect(result.isError).toBe(true);
  });

  it("marks directory-creation failures as a tool error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => pdfResponse()),
    );
    vi.mocked(mkdir).mockRejectedValueOnce(new Error("EACCES: permission denied"));

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(result.content[0].text).toBe("Error: EACCES: permission denied");
    expect(result.isError).toBe(true);
  });

  it("marks file-write failures as a tool error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => pdfResponse()),
    );
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("ENOSPC: no space left on device"));

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(result.content[0].text).toBe("Error: ENOSPC: no space left on device");
    expect(result.isError).toBe(true);
  });

  it("reports success with the destination path and no error flag", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => pdfResponse()),
    );

    const result = await downloadPaperTool.execute("call-1", { paperId: "2301.12345" });

    expect(result.content[0].text).toMatch(/^Downloaded to: .*2301\.12345\.pdf$/);
    expect(result.isError).toBe(false);
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "download_paper")).toBe(downloadPaperTool);
  });
});
