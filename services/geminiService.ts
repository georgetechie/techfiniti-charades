
import { Clue } from "../types";
import { v4 as uuidv4 } from 'uuid';
import { PREDEFINED_CLUES } from '../data/clues';

// Helper to shuffle array
const shuffle = <T>(array: T[]): T[] => {
  const newArray = [...array];
  for (let i = newArray.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newArray[i], newArray[j]] = [newArray[j], newArray[i]];
  }
  return newArray;
};

// /api/clues accepts at most this many per request, so it is also the most the UI offers
export const MAX_CLUES_PER_REQUEST = 50;
const DEFAULT_CLUE_COUNT = 20;

// Clue amount from a form field (which may be blank, so NaN)
export const clampClueCount = (n: number): number =>
  Number.isFinite(n) ? Math.min(MAX_CLUES_PER_REQUEST, Math.max(1, Math.round(n))) : DEFAULT_CLUE_COUNT;

export interface GenerateCluesResult {
  clues: Clue[];
  /** Set when fewer clues than requested were produced; safe to show to the user. */
  warning?: string;
}

class ClueApiError extends Error {
  constructor(readonly status: number, readonly retryAfterSec?: number) {
    super(`Clue API responded ${status}`);
  }
}

// Plain-language reason for a failed AI top-up
const describeFailure = (error: unknown): string => {
  if (error instanceof ClueApiError) {
    if (error.status === 429) {
      return error.retryAfterSec
        ? `Too many clue requests right now. Try again in ${error.retryAfterSec} seconds.`
        : 'Too many clue requests right now. Try again in a minute.';
    }
    if (error.status === 503) return 'AI clues are not available right now.';
    if (error.status === 400) return 'The clue request was invalid.';
  }
  return "Couldn't reach the AI clue generator.";
};

export const generateClues = async (
  category: string, 
  count: number, 
  difficulty: 'Easy' | 'Medium' | 'Hard',
  avoidList: string[] = []
): Promise<GenerateCluesResult> => {
  count = clampClueCount(count);
  const avoidSet = new Set(avoidList.map(t => t.toLowerCase()));

  // 1. Try to fetch from local predefined list first for speed and reliability
  let localPool: string[] = [];
  
  if (category === 'Random') {
    Object.values(PREDEFINED_CLUES).forEach(list => {
      localPool = [...localPool, ...list];
    });
  } else if (PREDEFINED_CLUES[category]) {
    localPool = PREDEFINED_CLUES[category];
  }

  // Filter out clues that are already in the game
  localPool = localPool.filter(text => !avoidSet.has(text.toLowerCase()));

  // Shuffle local pool
  localPool = shuffle(localPool);
  
  const cluesToReturn: Clue[] = [];
  const takenTexts = new Set<string>(avoidList); // Initialize with avoided items to prevent internal dupe

  // Take up to 'count' from local
  const localCount = Math.min(count, localPool.length);
  for (let i = 0; i < localCount; i++) {
    cluesToReturn.push({
      id: uuidv4(),
      text: localPool[i],
      status: 'pending'
    });
    takenTexts.add(localPool[i]);
  }

  // If we satisfied the count locally, return immediately
  if (cluesToReturn.length >= count) {
    return { clues: cluesToReturn.slice(0, count) };
  }

  let failure: string | undefined;

  // 2. If we need more, fetch from AI
  const needed = count - cluesToReturn.length;
  console.log(`Fetching ${needed} more clues from AI for category: ${category}`);

  try {
    // The Gemini key lives server-side; see functions/api/clues.ts
    const response = await fetch('/api/clues', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, count: needed, difficulty, avoidList: avoidList.slice(0, 10) }),
    });
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('Retry-After'));
      throw new ClueApiError(response.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
    }

    const parsed = await response.json();
    const strings: string[] = parsed.clues || [];

    strings.forEach(text => {
      // Filter AI duplicates
      if (!takenTexts.has(text) && !avoidSet.has(text.toLowerCase())) {
          cluesToReturn.push({
              id: uuidv4(),
              text,
              status: 'pending'
          });
          takenTexts.add(text);
      }
    });

  } catch (error) {
    console.error("Failed to generate clues from AI", error);
    failure = describeFailure(error);
  }

  if (cluesToReturn.length >= count) return { clues: cluesToReturn };

  const got = cluesToReturn.length;
  const shortfall = failure
    ? `${failure} ${got > 0 ? `Only ${got} of ${count} clues were added.` : 'No clues were added.'}`
    : `Only ${got} of ${count} clues were available for this category.`;
  return { clues: cluesToReturn, warning: shortfall };
};
