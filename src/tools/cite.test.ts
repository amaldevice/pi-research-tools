import { Value } from "typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";
import { citeTool } from "./cite.js";
import registerExtension from "../index.js";

type Format = "apa" | "ieee" | "vancouver" | "chicago" | "harvard" | "bibtex" | "ris" | "csl-json";

const acceptByFormat: Array<[Format, string]> = [
  ["apa", "text/x-bibliography; style=apa"],
  ["ieee", "text/x-bibliography; style=ieee"],
  ["vancouver", "text/x-bibliography; style=vancouver"],
  ["chicago", "text/x-bibliography; style=chicago"],
  ["harvard", "text/x-bibliography; style=harvard"],
  ["bibtex", "application/x-bibtex"],
  ["ris", "application/x-research-info-systems"],
  ["csl-json", "application/vnd.citationstyles.csl+json"],
];

const citationByFormat: Record<Format, string> = {
  apa: "Guizzo, G., Sarro, F., & Harman, M. (2020). Cost measures matter.",
  ieee: "[1]G. Guizzo, F. Sarro, and M. Harman, “Cost measures matter,” 2020.",
  vancouver: "Guizzo G, Sarro F, Harman M. Cost measures matter. 2020.",
  chicago: "Guizzo, Giovani, Federica Sarro, and Mark Harman. Cost Measures Matter. 2020.",
  harvard: "Guizzo, G., Sarro, F. and Harman, M. (2020) Cost measures matter.",
  bibtex: "@inproceedings{Guizzo_2020,\n\tdoi = {10.1145/3368089.3409742},\n}",
  ris: "TY  - CPAPER\nDO  - 10.1145/3368089.3409742\nER  -",
  "csl-json": '{"DOI":"10.1145/3368089.3409742","type":"proceedings-article"}',
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("cite tool", () => {
  it.each(acceptByFormat)("negotiates %s through content negotiation", async (format, accept) => {
    const citation = citationByFormat[format];
    const fetchMock = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(citation, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await citeTool.execute("call-1", { id: "10.1145/3368089.3409742", format });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://doi.org/10.1145%2F3368089.3409742",
      expect.objectContaining({ headers: { Accept: accept } }),
    );
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(result.content).toEqual([{ type: "text", text: citation }]);
    expect(result.structuredContent).toEqual({ id: "10.1145/3368089.3409742", format, citation });
    expect(Value.Check(citeTool.outputSchema, result.structuredContent)).toBe(true);
    expect(result.details).toEqual({});
    expect(result.isError).toBe(false);
  });

  it.each(["https://doi.org/10.5281/zenodo.7667476", "doi:10.5281/zenodo.7667476"])(
    "resolves a DataCite/Zenodo DOI given as %s through the same path",
    async (id) => {
      const fetchMock = vi.fn(async () => new Response(citationByFormat.bibtex, { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);

      const result = await citeTool.execute("call-1", { id, format: "bibtex" });

      expect(fetchMock).toHaveBeenCalledWith(
        "https://doi.org/10.5281%2Fzenodo.7667476",
        expect.objectContaining({ headers: { Accept: "application/x-bibtex" } }),
      );
      expect(result.structuredContent).toEqual({
        id,
        format: "bibtex",
        citation: citationByFormat.bibtex,
      });
    },
  );

  it("fails with a clear message when the DOI cannot be resolved", async () => {
    const fetchMock = vi.fn(async () => new Response("Resource not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await citeTool.execute("call-1", { id: "10.1234/nope", format: "apa" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("10.1234/nope");
    expect(result.structuredContent).toBeUndefined();
  });

  it("settles a stalled request as a tool error at the deadline", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: unknown, options?: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("The operation was aborted.", "TimeoutError")),
            { once: true },
          );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = citeTool.execute("call-1", { id: "10.1145/3368089.3409742", format: "apa" });
    const result = await vi.advanceTimersByTimeAsync(6000).then(() => pending);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("10.1145/3368089.3409742");
    expect(result.structuredContent).toBeUndefined();
  });

  it("returns a tool error when the network request fails", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await citeTool.execute("call-1", {
      id: "10.1145/3368089.3409742",
      format: "apa",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("10.1145/3368089.3409742");
    expect(result.structuredContent).toBeUndefined();
  });

  it("returns a tool error when reading the response body fails", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () => {
        throw new Error("body boom");
      },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await citeTool.execute("call-1", {
      id: "10.1145/3368089.3409742",
      format: "apa",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("10.1145/3368089.3409742");
    expect(result.structuredContent).toBeUndefined();
  });

  it("is registered by the extension as the exported object", () => {
    const registered: Array<{ name: string }> = [];
    registerExtension({ registerTool: (tool: { name: string }) => registered.push(tool) } as never);

    expect(registered.find((tool) => tool.name === "cite")).toBe(citeTool);
  });
});
