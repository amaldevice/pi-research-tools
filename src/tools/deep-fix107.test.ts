import { afterEach, describe, expect, it, vi } from "vitest";
import type { Paper } from "../types.js";
import { arxivKey, doiKey } from "../identifiers.js";
import { createDeepResearchTool, type DeepResearchPayload } from "./deep-research.js";

describe("identifier dedup keys (F9)", () => {
  it("doiKey strips doi:/doi.org prefixes and lowercases", () => {
    expect(doiKey("10.1234/Widget")).toBe("10.1234/widget");
    expect(doiKey("doi:10.1234/Widget")).toBe("10.1234/widget");
    expect(doiKey("https://doi.org/10.1234/Widget")).toBe("10.1234/widget");
    expect(doiKey("https://dx.doi.org/10.1234/Widget")).toBe("10.1234/widget");
  });

  it("arxivKey lowercases and strips the version suffix", () => {
    expect(arxivKey("2401.00001v3")).toBe("2401.00001");
    expect(arxivKey("hep-ph/9901001v2")).toBe("hep-ph/9901001");
  });
});

const QUERY = "widget cache";

function relevantText(seed: string): string {
  const sentences = [0, 1, 2].map(
    (i) =>
      `widget cache ${seed}alpha${i} ${seed}beta${i} provides detailed widget cache guidance for engineers.`,
  );
  return `# ${seed}\n\n${sentences.join(" ")}`;
}

function result(url: string) {
  return { title: url, url, snippet: "s", engine: "stub" };
}

function stubSearchWeb(resultsFor: (query: string) => unknown[]) {
  return async (params: { query: string }) => ({
    payload: {
      query: params.query,
      engine: "stub",
      results: resultsFor(params.query),
      fallbacks: [],
      tried: ["stub"],
      filters: { domains: "none" as const, recency: "none" as const },
      provenance: "untrusted_web_data" as const,
    },
    isError: false,
  });
}

function hangingRead(started: string[]) {
  return (url: string, options?: { signal?: AbortSignal }) =>
    new Promise<never>((_resolve, reject) => {
      started.push(url);
      options?.signal?.addEventListener(
        "abort",
        () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        { once: true },
      );
    });
}

function instantRead(url: string) {
  return Promise.resolve({
    title: url,
    text: relevantText(url.replace(/[^a-z0-9]/gi, "")),
    contentType: "text/markdown",
    finalUrl: url,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("deep_research deadline anchored at call start (F1)", () => {
  it("slow search phase + hanging reads: partial Digest at 100% of the CALL clock", async () => {
    vi.useFakeTimers();
    const started: string[] = [];
    // Search consumes ~30% of the 20s quick clock (6s), then reads hang.
    const searchWeb = async (params: { query: string }) => {
      await new Promise((r) => setTimeout(r, 6_000));
      return {
        payload: {
          query: params.query,
          engine: "stub",
          results: [result("https://slow.example/p")],
          fallbacks: [],
          tried: ["stub"],
          filters: { domains: "none" as const, recency: "none" as const },
          provenance: "untrusted_web_data" as const,
        },
        isError: false,
      };
    };
    const t = createDeepResearchTool({
      searchWeb,
      readPage: hangingRead(started),
    } as never);
    let settled = false;
    const pending = t
      .execute("call-1", { query: QUERY, depth: "quick", sources: ["web"] })
      .then((r) => {
        settled = true;
        return r;
      });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(started).toHaveLength(1); // reading began after the slow search
    await vi.advanceTimersByTimeAsync(13_999); // 19.999s of CALL clock
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1); // 100% of call clock (search+clock would be 26s)
    const res = await pending;
    expect(settled).toBe(true);
    const payload = res.structuredContent as DeepResearchPayload;
    expect(payload.partial).toBe(true);
    expect(payload.partialReason).toBe("the deadline hit");
  });
});

function paper(overrides: Partial<Paper> = {}): Paper {
  return {
    title: "Widget Cache Study",
    url: "https://doi.org/10.1234/widget",
    doi: "10.1234/widget",
    arxivId: "2401.00001",
    authors: ["Ada Lovelace"],
    venue: "Journal of Widgets",
    year: 2026,
    abstract: relevantText("paper").split("\n\n")[1],
    providers: ["arxiv"],
    ...overrides,
  };
}

describe("deep_research academic-only filters and degraded outcome (F4/F5)", () => {
  it("payload.filters reflect this call's recency/domains when no web search ran", async () => {
    const t = createDeepResearchTool({
      searchAcademic: async (query: string) => ({
        query,
        providers: ["arxiv", "openalex", "crossref"],
        results: [paper()],
        errors: [],
      }),
    } as never);
    const res = await t.execute("call-1", {
      query: QUERY,
      sources: ["academic"],
      recency: "month",
      domains: ["example.com"],
    });
    const payload = res.structuredContent as DeepResearchPayload;
    expect(payload.filters.recency).toBe("client");
    expect(payload.filters.domains).toBe("client");
  });

  it("academic-only degraded with no Passages is an error", async () => {
    const t = createDeepResearchTool({
      searchAcademic: async (query: string) => ({
        query,
        providers: ["arxiv"],
        results: [paper({ abstract: undefined })],
        errors: [{ provider: "ieee", message: "timeout" }],
      }),
    } as never);
    const res = await t.execute("call-1", { query: QUERY, sources: ["academic"] });
    expect(res.isError).toBe(true);
    const payload = res.structuredContent as DeepResearchPayload;
    expect(payload.passages).toEqual([]);
    expect(payload.partial).toBe(true);
  });

  it("academic-only degraded but with Passages stays a successful partial", async () => {
    const t = createDeepResearchTool({
      searchAcademic: async (query: string) => ({
        query,
        providers: ["arxiv"],
        results: [paper()],
        errors: [],
      }),
    } as never);
    const res = await t.execute("call-1", { query: QUERY, sources: ["academic"] });
    expect(res.isError).toBe(false);
    const payload = res.structuredContent as DeepResearchPayload;
    expect(payload.passages.length).toBeGreaterThan(0);
    expect(payload.partial).toBe(true);
  });
});

describe("deep_research 6/12 cap after dedup (F6)", () => {
  it("academic candidates all near-dup-removed: web may take more than 6", async () => {
    const urls = Array.from({ length: 8 }, (_, i) => `https://h${i}.example/p${i}`);
    const webText = relevantText("webbase");
    const t = createDeepResearchTool({
      searchWeb: stubSearchWeb(() => urls.map(result)),
      readPage: async (url: string) => ({
        title: url,
        text: url.includes("h0") ? webText : relevantText(url.replace(/[^a-z0-9]/gi, "")),
        contentType: "text/markdown",
        finalUrl: url,
      }),
      searchAcademic: async (query: string) => ({
        query,
        providers: ["arxiv", "openalex", "crossref"],
        // Abstract identical to h0's page text: near-dup removed in favour of web.
        results: [paper({ abstract: webText.split("\n\n")[1] })],
        errors: [],
      }),
    } as never);
    const res = await t.execute("call-1", { query: QUERY, sources: ["web", "academic"] });
    const payload = res.structuredContent as DeepResearchPayload;
    const webPassages = payload.passages.filter(
      (p) => payload.sources.find((s) => s.number === p.source)?.kind === "web",
    );
    expect(webPassages.length).toBeGreaterThan(6);
  });
});

describe("deep_research maxChars re-verified after stats refresh (F7)", () => {
  it("final Rendering and Payload stay within maxChars when durationMs gains a digit", async () => {
    let late = false;
    let lateCalls = 0;
    const now = () => {
      if (!late) return 0;
      lateCalls += 1;
      // The assembling loop sees 999ms (924-char Payload); refreshing stats to
      // 1000ms after the loop would push the Payload to 925 chars.
      return lateCalls <= 2 ? 999 : 1000;
    };
    const readPage = async (url: string) => {
      late = true;
      return instantRead(url);
    };
    const t = createDeepResearchTool({
      searchWeb: stubSearchWeb(() => [result("https://a.example/p")]),
      readPage,
      now,
    } as never);
    const maxChars = 924;
    const res = await t.execute("call-1", {
      query: QUERY,
      sources: ["web"],
      maxChars,
    });
    const text = res.content[0]!.text as string;
    expect(text.length).toBeLessThanOrEqual(maxChars);
    expect(JSON.stringify(res.structuredContent).length).toBeLessThanOrEqual(maxChars);
  });
});
