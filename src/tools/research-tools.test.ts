import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import registerExtension from "../index.js";
import {
  hiddenToolNames,
  isHidden,
  readWebAccessToolNames,
  researchToolsPointer,
} from "./research-tools.js";

const tempDir = mkdtempSync(join(tmpdir(), "pi-research-tools-"));

function writeConfig(name: string, contents: string): string {
  const path = join(tempDir, name);
  writeFileSync(path, contents);
  return path;
}

afterEach(() => {
  // Env overrides are per-test; never leak them into the next test or file.
  vi.unstubAllEnvs();
});

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("isHidden", () => {
  it("matches only names in the hidden set", () => {
    const hidden = new Set(["academic_search", "web_search"]);

    expect(isHidden("academic_search", hidden)).toBe(true);
    expect(isHidden("web_search", hidden)).toBe(true);
    expect(isHidden("cite", hidden)).toBe(false);
    expect(isHidden("unrelated_tool", hidden)).toBe(false);
  });
});

describe("readWebAccessToolNames", () => {
  it("respects renamed toolNames from the pi-web-access config", () => {
    const path = writeConfig(
      "renamed.json",
      JSON.stringify({
        web_enable: "web_enable",
        toolNames: {
          webSearch: "search_the_web",
          sourceCheck: "verify_source",
          fetchContent: "read_url",
          getSearchContent: "read_results",
        },
      }),
    );

    expect(readWebAccessToolNames(path)).toEqual({
      webSearch: "search_the_web",
      sourceCheck: "verify_source",
      fetchContent: "read_url",
      getSearchContent: "read_results",
    });
  });

  it("falls back to the default names when the config is missing", () => {
    expect(readWebAccessToolNames(join(tempDir, "missing.json"))).toEqual({
      webSearch: "web_search",
      sourceCheck: "source_check",
      fetchContent: "fetch_content",
      getSearchContent: "get_search_content",
    });
  });

  it("falls back to the default names when the config is malformed", () => {
    const path = writeConfig("malformed.json", "{ not json");

    expect(readWebAccessToolNames(path)).toEqual({
      webSearch: "web_search",
      sourceCheck: "source_check",
      fetchContent: "fetch_content",
      getSearchContent: "get_search_content",
    });
  });

  it("falls back to the default names when the config is not an object", () => {
    const path = writeConfig("array.json", "[]");

    expect(readWebAccessToolNames(path)).toEqual({
      webSearch: "web_search",
      sourceCheck: "source_check",
      fetchContent: "fetch_content",
      getSearchContent: "get_search_content",
    });
  });
});

describe("readWebAccessToolNames with env overrides", () => {
  it("honours PI_CODING_AGENT_DIR ahead of XDG_CONFIG_HOME", () => {
    const agentDir = mkdtempSync(join(tempDir, "agent-"));
    const xdgDir = mkdtempSync(join(tempDir, "xdg-"));
    mkdirSync(join(xdgDir, "pi"), { recursive: true });
    writeFileSync(
      join(agentDir, "web-search.json"),
      JSON.stringify({ toolNames: { webSearch: "agent_web" } }),
    );
    writeFileSync(
      join(xdgDir, "pi", "web-search.json"),
      JSON.stringify({ toolNames: { webSearch: "xdg_web" } }),
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    vi.stubEnv("XDG_CONFIG_HOME", xdgDir);

    expect(readWebAccessToolNames().webSearch).toBe("agent_web");
    const result = researchToolsPointer.prepareLoadout({ declared: [{ name: "agent_web" }] });
    expect(result?.hiddenDeclarations).toEqual(["agent_web"]);
  });

  it("honours $XDG_CONFIG_HOME/pi when PI_CODING_AGENT_DIR is unset", () => {
    const xdgDir = mkdtempSync(join(tempDir, "xdg2-"));
    mkdirSync(join(xdgDir, "pi"), { recursive: true });
    writeFileSync(
      join(xdgDir, "pi", "web-search.json"),
      JSON.stringify({ toolNames: { fetchContent: "xdg_fetch" } }),
    );
    vi.stubEnv("XDG_CONFIG_HOME", xdgDir);

    expect(readWebAccessToolNames().fetchContent).toBe("xdg_fetch");
  });

  it("falls back to defaults when the XDG config does not exist", () => {
    vi.stubEnv("XDG_CONFIG_HOME", mkdtempSync(join(tempDir, "xdg3-")));

    expect(readWebAccessToolNames()).toEqual({
      webSearch: "web_search",
      sourceCheck: "source_check",
      fetchContent: "fetch_content",
      getSearchContent: "get_search_content",
    });
  });
});

describe("hiddenToolNames", () => {
  it("combines the ten package tools with the resolved pi-web-access names", () => {
    const hidden = hiddenToolNames({
      webSearch: "search_the_web",
      sourceCheck: "verify_source",
      fetchContent: "read_url",
      getSearchContent: "read_results",
    });

    expect([...hidden].sort()).toEqual(
      [
        "academic_search",
        "paper_detail",
        "download_paper",
        "cite",
        "snowball",
        "alpha_search",
        "hf_search",
        "fetch_page",
        "search_web",
        "deep_research",
        "search_the_web",
        "verify_source",
        "read_url",
        "read_results",
      ].sort(),
    );
  });
});

describe("research_tools pointer loadout hook", () => {
  const configPath = writeConfig(
    "hook-config.json",
    JSON.stringify({
      toolNames: {
        webSearch: "search_the_web",
        sourceCheck: "verify_source",
        fetchContent: "read_url",
        getSearchContent: "read_results",
      },
    }),
  );

  const declared = [
    { name: "academic_search" },
    { name: "paper_detail" },
    { name: "search_the_web" },
    { name: "read_results" },
    { name: "unrelated_tool" },
  ];

  it("hides declared package tools and renamed pi-web-access tools", () => {
    const result = researchToolsPointer.prepareLoadout({ declared }, configPath);

    expect(result?.hiddenDeclarations.sort()).toEqual(
      ["academic_search", "paper_detail", "search_the_web", "read_results"].sort(),
    );
  });

  it("returns undefined when no declared tool is hidden", () => {
    expect(
      researchToolsPointer.prepareLoadout(
        { declared: [{ name: "read" }, { name: "bash" }] },
        configPath,
      ),
    ).toBeUndefined();
  });
});

describe("research_tools pointer", () => {
  it("has no outputSchema and is active by default", () => {
    expect(researchToolsPointer.name).toBe("research_tools");
    expect(researchToolsPointer).not.toHaveProperty("outputSchema");
    expect(researchToolsPointer.defaultActive).toBe(true);
  });

  it("lists only hidden tools that are actually registered", async () => {
    const ctx = {
      tools: [{ name: "academic_search" }, { name: "paper_detail" }, { name: "unrelated_tool" }],
    };

    const result = await researchToolsPointer.execute(
      "call-1",
      {},
      undefined,
      undefined,
      ctx as never,
    );

    expect(result.content).toEqual([
      {
        type: "text",
        text:
          "Hidden research tools (callable from codemode only):\n" +
          "- academic_search → tools.academic_search(...)\n" +
          "- paper_detail → tools.paper_detail(...)",
      },
    ]);
    expect(result.details).toEqual({ hidden: ["academic_search", "paper_detail"] });
    expect(result).not.toHaveProperty("structuredContent");
  });

  it("lists fetch_page with a usage example", async () => {
    const result = await researchToolsPointer.execute("call-fp", {}, undefined, undefined, {
      tools: [{ name: "fetch_page" }],
    } as never);

    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "- fetch_page → tools.fetch_page({ url: 'https://example.com' })",
      ),
    });
    expect(result.details).toEqual({ hidden: ["fetch_page"] });
  });

  it("lists search_web with a usage example", async () => {
    const result = await researchToolsPointer.execute("call-x", {}, undefined, undefined, {
      tools: [{ name: "search_web" }],
    } as never);

    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining("- search_web → tools.search_web({ query: '...' })"),
    });
    expect(result.details).toEqual({ hidden: ["search_web"] });
  });

  it("lists deep_research with a usage example", async () => {
    const result = await researchToolsPointer.execute("call-deep", {}, undefined, undefined, {
      tools: [{ name: "deep_research" }],
    } as never);

    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining("- deep_research → tools.deep_research({ query: '...' })"),
    });
    expect(result.details).toEqual({ hidden: ["deep_research"] });
  });

  it("reports when no hidden tool is registered", async () => {
    const result = await researchToolsPointer.execute("call-2", {}, undefined, undefined, {
      tools: [{ name: "read" }],
    } as never);

    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("(none registered)"),
    });
    expect(result.details).toEqual({ hidden: [] });
  });

  it("is registered once by the package extension", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.filter((tool) => tool.name === "research_tools")).toHaveLength(1);
  });

  it("lists tools through the host's getAllTools when the context carries none (omp)", async () => {
    const registered: Array<typeof researchToolsPointer> = [];
    registerExtension({
      registerTool: (tool: typeof researchToolsPointer) => registered.push(tool),
      getAllTools: () => [{ name: "academic_search" }, { name: "read" }],
    } as never);
    const pointer = registered.find((tool) => tool.name === "research_tools");

    const result = await pointer!.execute("call-3", {}, undefined, undefined, {} as never);

    expect(result.details).toEqual({ hidden: ["academic_search"] });
  });
});
