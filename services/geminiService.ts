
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

export const generateClues = async (
  category: string, 
  count: number, 
  difficulty: 'Easy' | 'Medium' | 'Hard',
  avoidList: string[] = []
): Promise<Clue[]> => {
  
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
    return cluesToReturn.slice(0, count);
  }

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
    if (!response.ok) throw new Error(`Clue API responded ${response.status}`);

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
    // Fallback if AI fails and we are short
    if (cluesToReturn.length === 0) {
         return Array.from({ length: needed }).map((_, i) => ({
            id: uuidv4(),
            text: `Fallback Clue ${i + 1}`,
            status: 'pending'
        }));
    }
  }

  return cluesToReturn;
};
