import { describe, expect, it } from "vitest";
import { canonicalUrlKey, publishedDateFrom, truncateSnippet } from "./shared.js";

describe("canonicalUrlKey (S1 shared dedup key)", () => {
  it("lowercases scheme/host and drops fragment, trailing slash and default port", () => {
    expect(canonicalUrlKey("HTTPS://Example.COM:443/a/b/#frag")).toBe("https://example.com/a/b");
    expect(canonicalUrlKey("http://Example.com:80/a/")).toBe("http://example.com/a");
  });

  it("keeps non-default ports, query and root path; scheme stays significant", () => {
    expect(canonicalUrlKey("https://example.com:8443/a?x=1")).toBe(
      "https://example.com:8443/a?x=1",
    );
    expect(canonicalUrlKey("https://example.com/")).toBe("https://example.com/");
    expect(canonicalUrlKey("http://example.com/a")).not.toBe(
      canonicalUrlKey("https://example.com/a"),
    );
  });

  it("falls back to the raw URL when unparseable", () => {
    expect(canonicalUrlKey("not a url")).toBe("not a url");
  });
});

describe("shared snippet/date helpers (T6)", () => {
  it("cuts snippets at 600 chars", () => {
    expect(truncateSnippet("x".repeat(700))).toBe("x".repeat(600));
  });

  it("extracts a YYYY-MM-DD prefix", () => {
    expect(publishedDateFrom("2026-01-02T03:04:05Z")).toBe("2026-01-02");
    expect(publishedDateFrom("nope")).toBeUndefined();
    expect(publishedDateFrom(42)).toBeUndefined();
  });
});
