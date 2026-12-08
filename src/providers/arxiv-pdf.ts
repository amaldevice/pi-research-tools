import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// arXiv PDF download — keyless
const DOWNLOAD_DIR = join(homedir(), "Downloads", "arxiv");

export async function downloadArxivPdf(
  paperId: string,
): Promise<{ success: boolean; path?: string; error?: string }> {
  // Clean paper ID (handle URLs and version suffixes)
  const cleanId = paperId.split("/").pop()?.replace(/v\d+$/, "") ?? paperId;

  try {
    const res = await fetch(`https://arxiv.org/pdf/${cleanId}`, {
      headers: { Accept: "application/pdf" },
      signal: AbortSignal.timeout(60_000),
      redirect: "follow",
    });

    if (!res.ok) {
      return { success: false, error: `arXiv ${res.status}: paper not found` };
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("pdf")) {
      return { success: false, error: `Unexpected content type: ${contentType}` };
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    await mkdir(DOWNLOAD_DIR, { recursive: true });
    const filepath = join(DOWNLOAD_DIR, `${cleanId}.pdf`);
    await writeFile(filepath, buffer);

    return { success: true, path: filepath };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}
