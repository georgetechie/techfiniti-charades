// Cleans the clue list parsed from the AI's reply. Shared by the Pages Function and the tests,
// so it must stay free of DOM and Workers types (like rateLimit.ts).

export const MAX_CLUE_LENGTH = 80;

/**
 * Keep at most `count` usable clues from `raw`. Non-strings, blank entries and over-long entries
 * are dropped (an over-long entry is more likely a sentence than a clue, so it is not truncated),
 * whitespace is tidied, and repeats are removed ignoring case.
 */
export const sanitizeClues = (raw: unknown, count: number): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const clues: string[] = [];
  for (const item of raw) {
    if (clues.length >= count) break;
    if (typeof item !== 'string') continue;
    const text = item.replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_CLUE_LENGTH) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clues.push(text);
  }
  return clues;
};
