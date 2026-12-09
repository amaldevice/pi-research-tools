/** Which source kinds a Digest draws from (`sources` param; travels as Payload `sourceKinds`). */
export type DeepSourceKind = "web" | "academic";

/**
 * Normalize the `sources` param: an array of "web"/"academic", a comma string
 * ("web,academic", as the CLI passes), or "both". Default is both. Returns
 * null for an unknown or empty selection (a config error, mirroring `queries`).
 * Single-sourced for the tool and the CLI (F8): empty tokens are rejected here,
 * so the CLI behaves exactly like the tool.
 */
export function resolveSources(value: unknown): DeepSourceKind[] | null {
  if (value === undefined || value === null) return ["web", "academic"];
  if (typeof value !== "string" && !Array.isArray(value)) return null;
  const tokens: string[] =
    typeof value === "string"
      ? value.split(",")
      : value.map((v) => (typeof v === "string" ? v : ""));
  const kinds = new Set<DeepSourceKind>();
  for (const raw of tokens) {
    const token = raw.trim().toLowerCase();
    if (token === "both") {
      kinds.add("web");
      kinds.add("academic");
    } else if (token === "web" || token === "academic") {
      kinds.add(token);
    } else {
      return null;
    }
  }
  if (kinds.size === 0) return null;
  return ["web", "academic"].filter((k) => kinds.has(k as DeepSourceKind)) as DeepSourceKind[];
}
