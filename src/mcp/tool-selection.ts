/**
 * Tool selection for `pi-research mcp --tools` (ADR 0009, spec #107).
 * Pure and dependency-free so cli-main can validate the flag before the
 * lazy server import. There is no pre-existing group concept in the
 * codebase (the pi extension registers tools flatly); the group names
 * `core`, `cite` and `snowball` come from spec #107 story 39, mirrored
 * here: `cite` and `snowball` are the single tools of those names.
 */

export const CORE_TOOL_NAMES = [
  "search_web",
  "fetch_page",
  "deep_research",
  "academic_search",
  "paper_detail",
] as const;

/** Canonical order for the widened set: core first, then the extras. */
export const ALL_TOOL_NAMES = [
  ...CORE_TOOL_NAMES,
  "cite",
  "snowball",
  "alpha_search",
  "hf_search",
  "download_paper",
] as const;

export const TOOL_GROUPS: Record<string, readonly string[]> = {
  core: CORE_TOOL_NAMES,
  cite: ["cite"],
  snowball: ["snowball"],
};

/**
 * Resolves a `--tools` value to canonical tool names: `all`, a comma list
 * of group names and/or tool names, deduplicated in canonical order.
 * `download_paper` is reachable only via `all` or its own name (ADR 0009).
 * Throws a clear error naming the unknown entry.
 */
export function resolveToolNames(spec: string | undefined): string[] {
  if (spec === undefined) return [...CORE_TOOL_NAMES];
  const wanted = new Set<string>();
  for (const raw of spec.split(",")) {
    const entry = raw.trim();
    if (entry === "") throw new Error(`Invalid --tools value '${spec}': empty entry`);
    if (entry === "all") {
      for (const name of ALL_TOOL_NAMES) wanted.add(name);
    } else if (Object.hasOwn(TOOL_GROUPS, entry)) {
      for (const name of TOOL_GROUPS[entry]!) wanted.add(name);
    } else if ((ALL_TOOL_NAMES as readonly string[]).includes(entry)) {
      wanted.add(entry);
    } else {
      throw new Error(
        `Unknown --tools entry '${entry}' (expected 'all', a group (${Object.keys(TOOL_GROUPS).join(", ")}), or a tool name (${ALL_TOOL_NAMES.join(", ")}))`,
      );
    }
  }
  return ALL_TOOL_NAMES.filter((name) => wanted.has(name));
}

/** Parses the arguments after `mcp`: only `--tools <value>` / `--tools=<value>`. */
export function parseMcpToolsFlag(args: string[]): string | undefined {
  let spec: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--tools") {
      const value = args[++i];
      if (value === undefined) throw new Error("Flag --tools requires a value");
      spec = value;
    } else if (arg.startsWith("--tools=")) {
      spec = arg.slice("--tools=".length);
      if (spec === "") throw new Error("Flag --tools requires a value");
    } else {
      throw new Error(`Unknown argument for mcp: ${arg} (expected --tools <value>)`);
    }
  }
  return spec;
}
