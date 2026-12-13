import { describe, expect, it } from 'vitest';
import { MAX_CLUE_LENGTH, sanitizeClues } from './clueText';

describe('sanitizeClues', () => {
  it('returns nothing for a reply that is not a list', () => {
    expect(sanitizeClues(undefined, 5)).toEqual([]);
    expect(sanitizeClues('Titanic', 5)).toEqual([]);
    expect(sanitizeClues({ 0: 'Titanic' }, 5)).toEqual([]);
  });

  it('drops non-strings and blank entries and tidies whitespace', () => {
    expect(sanitizeClues(['  Jaws ', 42, null, '   ', 'The\n  Lion   King'], 5)).toEqual(['Jaws', 'The Lion King']);
  });

  it('drops over-long entries rather than cutting them off', () => {
    const long = 'x'.repeat(MAX_CLUE_LENGTH + 1);
    expect(sanitizeClues([long, 'x'.repeat(MAX_CLUE_LENGTH)], 5)).toEqual(['x'.repeat(MAX_CLUE_LENGTH)]);
  });

  it('removes repeats ignoring case', () => {
    expect(sanitizeClues(['Jaws', 'jaws', 'JAWS ', 'Up'], 5)).toEqual(['Jaws', 'Up']);
  });

  it('keeps at most the requested number of usable clues', () => {
    expect(sanitizeClues(['', 'A', 'a', 'B', 'C'], 2)).toEqual(['A', 'B']);
  });
});
