import { afterEach, describe, expect, it, vi } from "vitest";
import { garudaDetailTool } from "./garuda-detail.js";
import registerExtension from "../index.js";

const html = `
<div class="ui segment article-display">
  <div style="margin: 30px">
    <xmp>Jurnal Fisioterapi</xmp>
    <xmp>Vol 2 No 1 (2022)</xmp>
    <h3 class="ui header"><xmp>EFEKTIFITAS PLIOMETRIK PUSH UP</xmp></h3>
    <a href="/author/view/1"><xmp>Ganesa P.D. Kurniawan</xmp></a>
    <p>Publish Date <br>26 Apr 2022</p>
    <xmp class="abstract-article">Plyometrics is a practical exercise.</xmp>
    <a href="http://download.example/pdf">Full PDF</a>
    <a href="#">DOI: 10.1234/abc</a>
  </div>
</div>
`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("garuda_detail tool", () => {
  it("fetches a detail page and renders the article", async () => {
    const fetchMock = vi.fn(async () => new Response(html, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await garudaDetailTool.execute("call-1", { garudaIdOrUrl: "3371289" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(result.content[0].text).toContain("# EFEKTIFITAS PLIOMETRIK PUSH UP");
    expect(result.content[0].text).toContain("DOI: 10.1234/abc");
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "garuda_detail")).toBe(garudaDetailTool);
  });
});
