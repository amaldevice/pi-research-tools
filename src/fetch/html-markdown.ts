/**
 * HTML -> markdown extraction (ADR 0005, docs/research/page-extraction-stack.md).
 *
 * `defuddle` (with `linkedom` for the DOM and `turndown` inside defuddle's
 * markdown conversion) is loaded by dynamic `import()` here, on first HTML
 * use only, so callers that never fetch HTML never load the stack. These are
 * exact-pinned runtime `dependencies` and stay external in the CLI bundle
 * (scripts/build-cli.mjs).
 */
export async function extractHtmlToMarkdown(
  html: string,
  url: string,
): Promise<{ text: string; title: string }> {
  const [{ Defuddle }, { parseHTML }] = await Promise.all([
    import("defuddle/node"),
    import("linkedom"),
  ]);
  const { document } = parseHTML(html);
  const result = await Defuddle(document, url, { markdown: true });
  const title = result.title?.trim() || document.title?.trim() || "";
  return { text: result.content ?? "", title };
}
