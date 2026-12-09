/**
 * Mechanical Sub-query expansion (#112, spec #107 Pipeline).
 *
 * Pure and deterministic: no LLM, no `site:` operators, no year variants ever.
 * Only used when the caller passes no `queries`; caller queries are never
 * rewritten. The verbatim question keeps origin "caller" (the #110 tracer
 * convention); every generated form is origin "expanded". Round 1 is the
 * verbatim/keyword/quoted set; round 2 is the deep feedback round.
 */
export interface SubQueryDraft {
  text: string;
  origin: "caller" | "expanded";
  round: 1 | 2;
}

/** The depth names (F12: single source; deep-research re-exports this as `DeepDepth`). */
export type DeepDepth = "quick" | "standard" | "deep";
export type ExpansionDepth = DeepDepth;

/** First-round Sub-queries at standard and deep (deep adds feedback later). */
const FIRST_ROUND_CAP = 3;
/** Question words plus common stopwords removed from the keyword form. */
const STOPWORDS = new Set([
  "what",
  "when",
  "where",
  "who",
  "whom",
  "whose",
  "why",
  "how",
  "which",
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "does",
  "do",
  "did",
  "can",
  "could",
  "should",
  "would",
  "will",
  "shall",
  "may",
  "might",
  "must",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "i",
  "you",
  "he",
  "she",
  "we",
  "they",
  "me",
  "my",
  "your",
  "our",
  "please",
  "tell",
  "explain",
  "describe",
  "in",
  "on",
  "of",
  "to",
  "for",
  "with",
  "about",
  "and",
  "or",
  "as",
  "at",
  "by",
  "from",
]);

export function tokensOf(text: string): string[] {
  return text.match(/[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*/g) ?? [];
}

function dedupeKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Identifiers: capitalised tokens or tokens containing a digit. The first
 * token is excluded — its capital is sentence position, not identity
 * (otherwise the question word "How" would always qualify).
 */
function identifiersOf(question: string): string[] {
  const seen = new Set<string>();
  const identifiers: string[] = [];
  for (const [index, token] of tokensOf(question).entries()) {
    if (index === 0 || token.length < 2) continue;
    if (!(/^[A-Z]/.test(token) || /\d/.test(token))) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    identifiers.push(token);
  }
  return identifiers;
}

/** First-round expansion: quick = verbatim only; standard/deep add keyword + quoted forms. */
export function expandQuestion(question: string, depth: ExpansionDepth): SubQueryDraft[] {
  const verbatim: SubQueryDraft = { text: question, origin: "caller", round: 1 };
  if (depth === "quick") return [verbatim];

  const drafts: SubQueryDraft[] = [verbatim];

  const keywordTokens = tokensOf(question).filter((token) => !STOPWORDS.has(token.toLowerCase()));
  if (keywordTokens.length >= 2) {
    drafts.push({ text: keywordTokens.join(" "), origin: "expanded", round: 1 });
  }

  // ADR 0007 does not fix the quoted shape: one standalone `"<identifier>"`
  // Sub-query per identifier, in encounter order, deduped, within the cap.
  for (const identifier of identifiersOf(question)) {
    drafts.push({ text: `"${identifier}"`, origin: "expanded", round: 1 });
  }

  const seen = new Set<string>();
  return drafts
    .filter((draft) => {
      const key = dedupeKey(draft.text);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, FIRST_ROUND_CAP);
}

/**
 * Deep feedback round: score terms by frequency across first-round snippets
 * (stopword-filtered, length >= 3, question terms excluded; ties alphabetical),
 * then append the top terms to the question — one Sub-query with the top 2
 * terms and, when a third exists, one with the top 3.
 */
export function feedbackSubQueries(
  question: string,
  snippets: string[],
  existingTexts: string[],
  maxNew: number,
): SubQueryDraft[] {
  if (maxNew <= 0) return [];
  const questionTerms = new Set(tokensOf(question).map((t) => t.toLowerCase()));
  const counts = new Map<string, number>();
  for (const snippet of snippets) {
    for (const term of tokensOf(snippet.toLowerCase())) {
      if (term.length < 3 || STOPWORDS.has(term) || questionTerms.has(term)) continue;
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 3)
    .map(([term]) => term);
  if (top.length === 0) return [];

  const base = question.trim();
  const candidates =
    top.length === 1
      ? [`${base} ${top[0]}`]
      : [`${base} ${top[0]} ${top[1]}`, ...(top[2] ? [`${base} ${top.join(" ")}`] : [])];

  const seen = new Set(existingTexts.map(dedupeKey));
  const drafts: SubQueryDraft[] = [];
  for (const text of candidates) {
    const key = dedupeKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    drafts.push({ text, origin: "expanded", round: 2 });
    if (drafts.length >= maxNew) break;
  }
  return drafts;
}
