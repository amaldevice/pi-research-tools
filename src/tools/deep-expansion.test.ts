import { describe, expect, it } from "vitest";
import { expandQuestion, feedbackSubQueries } from "./deep-expansion.js";

describe("mechanical Sub-query expansion (#112)", () => {
  it("quick runs the question verbatim only", () => {
    expect(expandQuestion("How does the widget cache work?", "quick")).toEqual([
      { text: "How does the widget cache work?", origin: "caller", round: 1 },
    ]);
  });

  it("standard adds a keyword form for a plain question, with no quoted form", () => {
    expect(expandQuestion("How does the widget cache work?", "standard")).toEqual([
      { text: "How does the widget cache work?", origin: "caller", round: 1 },
      { text: "widget cache work", origin: "expanded", round: 1 },
    ]);
  });

  it("standard adds a quoted form per identifier (capitalised or digit-bearing)", () => {
    expect(
      expandQuestion("What is PostgreSQL GPT-4 latency?", "standard").map((s) => s.text),
    ).toEqual(["What is PostgreSQL GPT-4 latency?", "PostgreSQL GPT-4 latency", '"PostgreSQL"']);
    // Cap is 3: verbatim + keyword + first identifier quoted.
    expect(expandQuestion("What is PostgreSQL GPT-4 latency?", "standard")).toHaveLength(3);
  });

  it("drops the keyword form when fewer than 2 tokens remain after stopword removal", () => {
    expect(expandQuestion("What is it?", "standard")).toEqual([
      { text: "What is it?", origin: "caller", round: 1 },
    ]);
    expect(expandQuestion("What is caching?", "standard")).toEqual([
      { text: "What is caching?", origin: "caller", round: 1 },
    ]);
  });

  it("removes duplicates: a keyword form equal to the verbatim question is not repeated", () => {
    expect(expandQuestion("widget cache", "standard")).toEqual([
      { text: "widget cache", origin: "caller", round: 1 },
    ]);
    expect(expandQuestion("widget   cache", "standard")).toEqual([
      { text: "widget   cache", origin: "caller", round: 1 },
    ]);
  });

  it("deep first round is the standard set (feedback is added later)", () => {
    expect(expandQuestion("How does the widget cache work?", "deep")).toEqual(
      expandQuestion("How does the widget cache work?", "standard"),
    );
  });

  it("never produces site: or appended year variants", () => {
    const produced = expandQuestion("What is the best widget cache library in 2024?", "standard");
    for (const sq of produced) {
      expect(sq.text).not.toMatch(/site:/i);
    }
    expect(produced.map((s) => s.text)).not.toContain("best widget cache library 2025");
    expect(produced.some((s) => s.text.includes("2025"))).toBe(false);
  });

  it("feedback appends the top-scoring snippet terms (frequency, alphabetical tie-break)", () => {
    const snippets = [
      "zebra zebra zebra apple mango widget cache",
      "zebra apple mango orchard widget",
      "apple zebra kiwi",
    ];
    // Frequencies: zebra 5, apple 3, mango 2, others 1. Question terms excluded.
    expect(feedbackSubQueries("widget cache tuning", snippets, ["widget cache tuning"], 2)).toEqual(
      [
        { text: "widget cache tuning zebra apple", origin: "expanded", round: 2 },
        { text: "widget cache tuning zebra apple mango", origin: "expanded", round: 2 },
      ],
    );
  });

  it("feedback respects the remaining cap and yields nothing without usable terms", () => {
    expect(feedbackSubQueries("widget cache", ["zebra zebra"], [], 0)).toEqual([]);
    expect(feedbackSubQueries("widget cache", ["the a is of"], [], 2)).toEqual([]);
    expect(feedbackSubQueries("widget cache", ["zebra zebra zebra"], [], 2)).toEqual([
      { text: "widget cache zebra", origin: "expanded", round: 2 },
    ]);
  });

  it("feedback does not duplicate an existing Sub-query", () => {
    expect(
      feedbackSubQueries(
        "widget cache zebra apple",
        ["zebra zebra apple"],
        ["widget cache zebra apple"],
        2,
      ),
    ).toEqual([]);
  });
});
