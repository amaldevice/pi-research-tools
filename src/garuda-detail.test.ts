import { describe, expect, it } from "vitest";
import { parseGarudaDetail, garudaIdFrom, garudaDetailUrl } from "./providers/garuda-detail.js";

const html = `
<div class="ui segment article-display">
  <div style="margin: 30px">
    <xmp>Jurnal Fisioterapi</xmp>
    <xmp>Vol 2 No 1 (2022)</xmp>
    <h3 class="ui header"><xmp>EFEKTIFITAS PLIOMETRIK PUSH UP</xmp></h3>
    <a href="/author/view/1"><xmp>Ganesa P.D. Kurniawan</xmp></a>
    <a href="/author/view/2"><xmp>Ahmad Syakib</xmp></a>
    <p>Publish Date <br>26 Apr 2022</p>
    <xmp class="abstract-article">Plyometrics is a practical exercise.</xmp>
    <a href="http://download.example/pdf">Full PDF</a>
    <a href="https://journal.example/78">Original Source</a>
    <a href="https://scholar.google.com/x">Check in Google Scholar</a>
    <a href="#">DOI: 10.1234/abc</a>
  </div>
</div>
`;

describe("garuda detail", () => {
  it("extracts id from URL or bare id", () => {
    expect(garudaIdFrom("3371289")).toBe("3371289");
    expect(garudaIdFrom("https://garuda.kemdiktisaintek.go.id/documents/detail/3371289")).toBe("3371289");
    expect(garudaDetailUrl("3371289")).toBe("https://garuda.kemdiktisaintek.go.id/documents/detail/3371289");
  });

  it("parses title, authors, abstract, links", () => {
    const d = parseGarudaDetail(html, "https://garuda.kemdiktisaintek.go.id/documents/detail/3371289");
    expect(d.title).toBe("EFEKTIFITAS PLIOMETRIK PUSH UP");
    expect(d.authors).toEqual(["Ganesa P.D. Kurniawan", "Ahmad Syakib"]);
    expect(d.publishDate).toBe("26 Apr 2022");
    expect(d.abstract).toContain("Plyometrics");
    expect(d.fullPdf).toContain("download.example");
    expect(d.doi).toBe("10.1234/abc");
    expect(d.citation).toContain("Ganesa");
  });
});
