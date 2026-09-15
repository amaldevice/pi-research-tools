import { describe, expect, it } from "vitest";
import { mergeResults } from "./search.js";
import type { SearchResponse } from "./types.js";

const resp = (provider: string, urls: string[], answer?: string): SearchResponse => ({
  provider,
  query: "q",
  results: urls.map((url) => ({ title: url, url, snippet: `snippet of ${url}` })),
  answer,
});

describe("mergeResults", () => {
  it("dedups by URL keeping first occurrence, caps at limit", () => {
    const merged = mergeResults([resp("a", ["u1", "u2"]), resp("b", ["u2", "u3"])], 5);
    expect(merged.results.map((r) => r.url)).toEqual(["u1", "u2", "u3"]);
    expect(merged.sources).toEqual(["a", "b"]);
  });

  it("caps at limit", () => {
    const merged = mergeResults([resp("a", ["u1", "u2", "u3"])], 2);
    expect(merged.results).toHaveLength(2);
  });

  it("joins answers with provider tags", () => {
    const merged = mergeResults([resp("a", ["u1"], "ans A"), resp("b", ["u2"])], 5);
    expect(merged.answer).toBe("[a] ans A");
  });

  it("returns undefined answer when none", () => {
    expect(mergeResults([resp("a", ["u1"])], 5).answer).toBeUndefined();
  });
});
