import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type ToolMap, type ToolResult } from "./cli.js";
import { downloadPaperTool } from "./tools/download-paper.js";

/** A fake tool that records its arguments and returns a fixed result. */
function fakeTool(result: Partial<ToolResult> = {}) {
  return {
    execute: vi.fn(async (_toolCallId: string, _params: unknown): Promise<ToolResult> => ({
      content: [{ type: "text", text: "rendered text" }],
      structuredContent: { ok: true },
      isError: false,
      details: {},
      ...result,
    })),
  };
}

function toolsWith(overrides: Partial<ToolMap> = {}): ToolMap {
  return {
    search: fakeTool() as ToolMap["search"],
    detail: fakeTool() as ToolMap["detail"],
    cite: fakeTool() as ToolMap["cite"],
    snowball: fakeTool() as ToolMap["snowball"],
    alpha: fakeTool() as ToolMap["alpha"],
    hf: fakeTool() as ToolMap["hf"],
    download: fakeTool() as ToolMap["download"],
    fetch: fakeTool() as ToolMap["fetch"],
    web: fakeTool() as ToolMap["web"],
    deep: fakeTool() as ToolMap["deep"],
    ...overrides,
  };
}

/** Params captured by a fake tool's single execute call. */
function captured(tool: ReturnType<typeof fakeTool>): Record<string, unknown> {
  return tool.execute.mock.calls[0][1] as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("usage and help", () => {
  it("prints usage with every subcommand and the global --json flag on no args", async () => {
    const out = await runCli([], toolsWith());

    expect(out.exitCode).toBe(0);
    expect(out.stderr).toBe("");
    for (const name of [
      "search",
      "detail",
      "cite",
      "snowball",
      "alpha",
      "hf",
      "download",
      "fetch",
      "web",
      "deep",
    ]) {
      expect(out.stdout).toContain(name);
    }
    expect(out.stdout).toContain("--json");
  });

  it("prints usage and exits 0 on --help or -h", async () => {
    for (const flag of ["--help", "-h"]) {
      const out = await runCli([flag], toolsWith());
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toContain("search");
      expect(out.stderr).toBe("");
    }
  });
});

describe("subcommand parsing", () => {
  it("search passes the query and defaults", async () => {
    const search = fakeTool();
    const out = await runCli(["search", "retrieval augmented generation"], toolsWith({ search }));

    expect(out.exitCode).toBe(0);
    expect(search.execute).toHaveBeenCalledTimes(1);
    expect(search.execute.mock.calls[0][0]).toBe("cli");
    expect(captured(search)).toEqual({ query: "retrieval augmented generation" });
    expect(out.stdout).toBe("rendered text\n");
  });

  it("search parses --num-results and --provider", async () => {
    const search = fakeTool();
    await runCli(
      ["search", "rag", "--num-results", "7", "--provider", "arxiv"],
      toolsWith({ search }),
    );

    expect(captured(search)).toEqual({ query: "rag", numResults: 7, provider: "arxiv" });
  });

  it("detail passes the id", async () => {
    const detail = fakeTool();
    await runCli(["detail", "10.1234/abc"], toolsWith({ detail }));

    expect(captured(detail)).toEqual({ id: "10.1234/abc" });
  });

  it("cite requires --format and passes it", async () => {
    const cite = fakeTool();
    await runCli(["cite", "10.1234/abc", "--format", "apa"], toolsWith({ cite }));

    expect(captured(cite)).toEqual({ id: "10.1234/abc", format: "apa" });
  });

  it("snowball parses --direction and --num-results", async () => {
    const snowball = fakeTool();
    await runCli(
      ["snowball", "10.1234/abc", "--direction", "forward", "--num-results", "3"],
      toolsWith({ snowball }),
    );

    expect(captured(snowball)).toEqual({ id: "10.1234/abc", direction: "forward", numResults: 3 });
  });

  it("snowball works with defaults", async () => {
    const snowball = fakeTool();
    await runCli(["snowball", "10.1234/abc"], toolsWith({ snowball }));

    expect(captured(snowball)).toEqual({ id: "10.1234/abc" });
  });

  it("alpha parses --mode", async () => {
    const alpha = fakeTool();
    await runCli(["alpha", "rag", "--mode", "agentic"], toolsWith({ alpha }));

    expect(captured(alpha)).toEqual({ query: "rag", mode: "agentic" });
  });

  it("hf parses --type and --num-results", async () => {
    const hf = fakeTool();
    await runCli(["hf", "llm", "--type", "dataset", "--num-results", "4"], toolsWith({ hf }));

    expect(captured(hf)).toEqual({ query: "llm", type: "dataset", numResults: 4 });
  });

  it("web parses --engine and --num-results", async () => {
    const web = fakeTool();
    const out = await runCli(
      ["web", "open web", "--engine", "exa", "--num-results", "3"],
      toolsWith({ web }),
    );

    expect(out.exitCode).toBe(0);
    expect(captured(web)).toEqual({ query: "open web", engine: "exa", numResults: 3 });
  });

  it("web parses repeatable --domain/--exclude-domain and --recency", async () => {
    const web = fakeTool();
    const out = await runCli(
      [
        "web",
        "open web",
        "--domain",
        "example.com",
        "--domain",
        "https://www.Sub.Example.org/path",
        "--exclude-domain",
        "bad.example.com",
        "--recency",
        "week",
      ],
      toolsWith({ web }),
    );

    expect(out.exitCode).toBe(0);
    expect(captured(web)).toEqual({
      query: "open web",
      domains: ["example.com", "https://www.Sub.Example.org/path"],
      excludeDomains: ["bad.example.com"],
      recency: "week",
    });
  });

  it.each([
    [["web", "q", "--recency", "bogus"]],
    [["web", "q", "--domain"]],
    [["web", "q", "--exclude-domain"]],
  ])("web filter usage error %j -> exit 2", async (argv) => {
    const web = fakeTool();
    const out = await runCli(argv, toolsWith({ web }));
    expect(out.exitCode).toBe(2);
    expect(web.execute).not.toHaveBeenCalled();
  });

  it("web --json prints the payload and a tool error exits 1", async () => {
    const web = fakeTool({ structuredContent: { engine: "exa", results: [] } });
    const ok = await runCli(["web", "q", "--json"], toolsWith({ web }));
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout).toBe(JSON.stringify({ engine: "exa", results: [] }, null, 2) + "\n");

    const failing = fakeTool({ content: [{ type: "text", text: "boom" }], isError: true });
    const bad = await runCli(["web", "q"], toolsWith({ web: failing }));
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toBe("boom\n");
  });

  it.each([[["web"]], [["web", "q", "--engine", "nope"]], [["web", "q", "--num-results", "abc"]]])(
    "web usage error %j -> exit 2",
    async (argv) => {
      const out = await runCli(argv, toolsWith());
      expect(out.exitCode).toBe(2);
    },
  );

  it("deep parses --max-chars and the search filters", async () => {
    const deep = fakeTool();
    const out = await runCli(
      [
        "deep",
        "widget cache",
        "--max-chars",
        "12000",
        "--domain",
        "example.com",
        "--exclude-domain",
        "bad.example.com",
        "--recency",
        "month",
      ],
      toolsWith({ deep }),
    );

    expect(out.exitCode).toBe(0);
    expect(captured(deep)).toEqual({
      query: "widget cache",
      maxChars: 12000,
      domains: ["example.com"],
      excludeDomains: ["bad.example.com"],
      recency: "month",
    });
    expect(out.stdout).toBe("rendered text\n");
  });

  it("deep parses repeatable --queries and --depth", async () => {
    const deep = fakeTool();
    const out = await runCli(
      ["deep", "widget cache", "--depth", "deep", "--queries", "alpha", "--queries", "bravo"],
      toolsWith({ deep }),
    );

    expect(out.exitCode).toBe(0);
    expect(captured(deep)).toEqual({
      query: "widget cache",
      depth: "deep",
      queries: ["alpha", "bravo"],
    });
  });

  it.each([
    ["web,academic", ["web", "academic"]],
    ["academic,web", ["web", "academic"]],
    ["both", ["web", "academic"]],
    ["academic", ["academic"]],
    ["web", ["web"]],
  ])("deep parses --sources %s", async (value, expected) => {
    const deep = fakeTool();
    const out = await runCli(["deep", "q", "--sources", value], toolsWith({ deep }));

    expect(out.exitCode).toBe(0);
    expect(captured(deep)).toEqual({ query: "q", sources: expected });
  });

  it("deep --json prints the Digest payload", async () => {
    const deep = fakeTool({ structuredContent: { query: "q", passages: [] } });
    const out = await runCli(["deep", "q", "--json"], toolsWith({ deep }));

    expect(out.exitCode).toBe(0);
    expect(out.stdout).toBe(JSON.stringify({ query: "q", passages: [] }, null, 2) + "\n");
  });

  it.each([
    [["deep"]],
    [["deep", "q", "--max-chars", "abc"]],
    [["deep", "q", "--recency", "bogus"]],
    [["deep", "q", "--sources", "bogus"]],
    [["deep", "q", "--sources", "web,bogus"]],
    // F8: empty tokens are rejected by the shared resolver, as in the tool.
    [["deep", "q", "--sources", "web,,academic"]],
    [["deep", "q", "--sources", ""]],
  ])("deep usage error %j -> exit 2", async (argv) => {
    const deep = fakeTool();
    const out = await runCli(argv, toolsWith({ deep }));
    expect(out.exitCode).toBe(2);
    expect(deep.execute).not.toHaveBeenCalled();
  });

  it("download passes the paperId", async () => {
    const download = fakeTool();
    const out = await runCli(["download", "2301.12345"], toolsWith({ download }));

    expect(captured(download)).toEqual({ paperId: "2301.12345" });
    expect(out.stdout).toBe("rendered text\n");
  });
});

describe("output formatting", () => {
  it("--json prints structuredContent as pretty JSON instead of the rendering", async () => {
    const search = fakeTool({ structuredContent: { query: "rag", results: [1, 2] } });
    const out = await runCli(["search", "rag", "--json"], toolsWith({ search }));

    expect(out.exitCode).toBe(0);
    expect(out.stdout).toBe(JSON.stringify({ query: "rag", results: [1, 2] }, null, 2) + "\n");
  });

  it("--json works in any position", async () => {
    const search = fakeTool({ structuredContent: { ok: true } });
    const out = await runCli(["--json", "search", "rag"], toolsWith({ search }));

    expect(out.stdout).toBe(JSON.stringify({ ok: true }, null, 2) + "\n");
  });

  it("download --json is rejected with a clear error and never calls the tool", async () => {
    const download = fakeTool();
    const out = await runCli(["download", "2301.12345", "--json"], toolsWith({ download }));

    expect(out.exitCode).toBe(2);
    expect(out.stdout).toBe("");
    expect(out.stderr).toMatch(/download.*--json|--json.*download/i);
    expect(download.execute).not.toHaveBeenCalled();
  });

  it("an isError result goes to stderr with exit 1", async () => {
    const search = fakeTool({ content: [{ type: "text", text: "boom" }], isError: true });
    const out = await runCli(["search", "rag"], toolsWith({ search }));

    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toBe("boom\n");
  });

  it("isError takes precedence over --json", async () => {
    const search = fakeTool({ content: [{ type: "text", text: "boom" }], isError: true });
    const out = await runCli(["search", "rag", "--json"], toolsWith({ search }));

    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toBe("boom\n");
  });

  it("a thrown execute goes to stderr with exit 1", async () => {
    const search = {
      execute: vi.fn(async () => {
        throw new Error("kaboom");
      }),
    } as ToolMap["search"];
    const out = await runCli(["search", "rag"], toolsWith({ search }));

    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toBe("kaboom\n");
  });
});

describe("input errors", () => {
  const cases: Array<{ name: string; argv: string[]; message: RegExp }> = [
    { name: "unknown command", argv: ["frobnicate"], message: /frobnicate/ },
    { name: "unknown flag", argv: ["search", "rag", "--bogus"], message: /--bogus/ },
    { name: "missing required positional", argv: ["search"], message: /query/ },
    { name: "missing required --format", argv: ["cite", "10.1/x"], message: /--format/ },
    { name: "invalid enum", argv: ["search", "rag", "--provider", "nope"], message: /provider/ },
    {
      name: "invalid number",
      argv: ["search", "rag", "--num-results", "abc"],
      message: /num-results/,
    },
    {
      name: "missing flag value",
      argv: ["search", "rag", "--num-results"],
      message: /num-results/,
    },
    { name: "extra positional", argv: ["search", "rag", "extra"], message: /extra/ },
  ];

  for (const { name, argv, message } of cases) {
    it(`${name} -> exit 2 with error and usage hint`, async () => {
      const out = await runCli(argv, toolsWith());

      expect(out.exitCode).toBe(2);
      expect(out.stdout).toBe("");
      expect(out.stderr).toMatch(message);
      expect(out.stderr).toContain("pi-research --help");
    });
  }
});

describe("inherited object-property names", () => {
  const inherited = ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"];
  for (const name of inherited) {
    it(`${name} -> exit 2 Unknown command, no tool execution`, async () => {
      const tools = toolsWith();
      const out = await runCli([name], tools);

      expect(out.exitCode).toBe(2);
      expect(out.stdout).toBe("");
      expect(out.stderr).toMatch(/Unknown command/);
      expect(out.stderr).toContain("pi-research --help");
      for (const tool of Object.values(tools)) {
        expect(tool.execute).not.toHaveBeenCalled();
      }
    });
  }
});

describe("download failures", () => {
  it("a failed download has empty stdout, an error on stderr, and exit 1", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    const out = await runCli(
      ["download", "2301.12345"],
      toolsWith({ download: downloadPaperTool as unknown as ToolMap["download"] }),
    );

    expect(out.stdout).toBe("");
    expect(out.stderr).toBe("Error: arXiv 404: paper not found\n");
    expect(out.exitCode).toBe(1);
  });

  it("a successful download prints the destination path to stdout and exits 0", async () => {
    const download = fakeTool({
      content: [{ type: "text", text: "Downloaded to: /tmp/arxiv/2301.12345.pdf" }],
    });
    const out = await runCli(["download", "2301.12345"], toolsWith({ download }));

    expect(out.stdout).toBe("Downloaded to: /tmp/arxiv/2301.12345.pdf\n");
    expect(out.stderr).toBe("");
    expect(out.exitCode).toBe(0);
  });
});

describe("no network", () => {
  it("uses only injected tools and never calls global fetch", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("network access attempted");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const search = fakeTool();
    await runCli(["search", "rag"], toolsWith({ search }));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(search.execute).toHaveBeenCalledTimes(1);
  });
});
