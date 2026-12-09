import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";

/** pi-web-access tool identifiers, with the defaults from its web-search.json. */
export interface WebAccessToolNames {
  webSearch: string;
  sourceCheck: string;
  fetchContent: string;
  getSearchContent: string;
}

const DEFAULT_WEB_ACCESS_TOOL_NAMES: WebAccessToolNames = {
  webSearch: "web_search",
  sourceCheck: "source_check",
  fetchContent: "fetch_content",
  getSearchContent: "get_search_content",
};

/** Mirror pi-web-access's getWebSearchConfigDir precedence, in order. */
function configCandidates(): string[] {
  const explicitDir = process.env.PI_CODING_AGENT_DIR;
  if (explicitDir) return [join(explicitDir, "web-search.json")];

  const legacy = join(homedir(), ".pi", "web-search.json");
  const xdgConfigHome = process.env.XDG_CONFIG_HOME;
  if (xdgConfigHome) {
    const xdg = join(xdgConfigHome, "pi", "web-search.json");
    if (existsSync(xdg)) return [xdg, legacy];
    if (existsSync(legacy)) return [legacy, xdg];
    return [xdg, legacy];
  }

  const agent = join(homedir(), ".pi", "agent", "web-search.json");
  if (existsSync(agent)) return [agent, legacy];
  if (existsSync(legacy)) return [legacy, agent];
  return [agent, legacy];
}

/** The tools owned by this package. garuda_detail is retired; paper_detail and snowball land with #19/#21. */
const PACKAGE_TOOL_NAMES = [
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
];

/** One usage example per new web tool, shown in the pointer listing (#60); other tools use the generic form. */
const TOOL_EXAMPLES: Record<string, string> = {
  fetch_page: "tools.fetch_page({ url: 'https://example.com' })",
  search_web: "tools.search_web({ query: '...' })",
  deep_research: "tools.deep_research({ query: '...' })",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renamed(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** Read pi-web-access's toolNames overrides, falling back to defaults on any config problem. */
export function readWebAccessToolNames(configPath?: string): WebAccessToolNames {
  const candidates = configCandidates();
  const path = configPath ?? candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { ...DEFAULT_WEB_ACCESS_TOOL_NAMES };
  }
  const names = isRecord(parsed) && isRecord(parsed.toolNames) ? parsed.toolNames : {};
  return {
    webSearch: renamed(names.webSearch, DEFAULT_WEB_ACCESS_TOOL_NAMES.webSearch),
    sourceCheck: renamed(names.sourceCheck, DEFAULT_WEB_ACCESS_TOOL_NAMES.sourceCheck),
    fetchContent: renamed(names.fetchContent, DEFAULT_WEB_ACCESS_TOOL_NAMES.fetchContent),
    getSearchContent: renamed(
      names.getSearchContent,
      DEFAULT_WEB_ACCESS_TOOL_NAMES.getSearchContent,
    ),
  };
}

/** Every tool the pointer hides: this package's tools plus pi-web-access's (possibly renamed) ones. */
export function hiddenToolNames(config: WebAccessToolNames): Set<string> {
  return new Set([
    ...PACKAGE_TOOL_NAMES,
    config.webSearch,
    config.sourceCheck,
    config.fetchContent,
    config.getSearchContent,
  ]);
}

/** Whether a declared tool name belongs in the hidden set. */
export function isHidden(
  name: string,
  hiddenNames: ReadonlySet<string> | readonly string[],
): boolean {
  if ("has" in hiddenNames) return hiddenNames.has(name);
  return hiddenNames.includes(name);
}

interface Loadout {
  declared: Array<{ name: string }>;
}

interface PointerContext {
  tools: Array<{ name: string }>;
}

type PointerTool = ToolDefinition & {
  defaultActive: boolean;
  prepareLoadout(
    loadout: Loadout,
    configPath?: string,
  ): { hiddenDeclarations: string[] } | undefined;
};

/**
 * The one tool declared to the model. Hiding uses codemode's own mechanism
 * (`prepareLoadout` + `hiddenDeclarations`): the other tools stay active and
 * callable from scripts, but their declarations are left out of requests.
 */
function createPointerDefinition(listHostTools: () => Array<{ name: string }>) {
  return {
    name: "research_tools",
    label: "research_tools",
    // pi only calls prepareLoadout for active tools.
    defaultActive: true,
    description:
      "Pointer to the hidden research tools. They are NOT declared to the model — call them from a " +
      "codemode script via tools.<name>(), e.g. await tools.academic_search({ query: '...' }). " +
      "Call this tool only to list which research tools are currently registered.",
    promptSnippet:
      "Research tools are hidden from direct calls — reach them through codemode scripts (tools.<name>()). " +
      "Call research_tools to list them.",
    parameters: Type.Object({}),
    prepareLoadout(loadout: Loadout, configPath?: string) {
      const hidden = hiddenToolNames(readWebAccessToolNames(configPath));
      const declaredNames = new Set(loadout.declared.map((tool) => tool.name));
      const hiddenDeclarations = [...declaredNames].filter((name) => isHidden(name, hidden));
      return hiddenDeclarations.length > 0 ? { hiddenDeclarations } : undefined;
    },
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const hidden = hiddenToolNames(readWebAccessToolNames());
      // pi puts the tool list on ctx; omp does not, so ask the host API instead.
      const registered = ((ctx as unknown as PointerContext).tools ?? listHostTools())
        .map((tool) => tool.name)
        .filter((name) => isHidden(name, hidden))
        .sort();
      const lines = registered
        .map((name) => `- ${name} → ${TOOL_EXAMPLES[name] ?? `tools.${name}(...)`}`)
        .join("\n");
      return {
        content: [
          {
            type: "text" as const,
            text: `Hidden research tools (callable from codemode only):\n${lines || "(none registered)"}`,
          },
        ],
        details: { hidden: registered },
      };
    },
  } satisfies PointerTool;
}

export function createResearchToolsPointer(
  listHostTools: () => Array<{ name: string }> = () => [],
): PointerTool {
  return defineTool(createPointerDefinition(listHostTools)) as unknown as PointerTool;
}

export const researchToolsPointer = createResearchToolsPointer();
