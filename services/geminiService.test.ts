import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampClueCount, generateClues, MAX_CLUES_PER_REQUEST } from './geminiService';
import { PREDEFINED_CLUES } from '../data/clues';

// A category with no built-in clues forces every request through the AI endpoint
const AI_ONLY = 'No Such Category';

const mockFetch = (impl: () => Promise<Response> | Response) => {
  const fn = vi.fn(async () => impl());
  vi.stubGlobal('fetch', fn);
  return fn;
};
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('generateClues', () => {
  it('serves from the built-in list without calling the API when it has enough', async () => {
    const fetchFn = mockFetch(() => json({ clues: [] }));
    const category = Object.keys(PREDEFINED_CLUES)[0];
    const result = await generateClues(category, 3, 'Easy');
    expect(result.clues).toHaveLength(3);
    expect(result.warning).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('returns AI clues with no warning when the request is satisfied', async () => {
    mockFetch(() => json({ clues: ['One', 'Two'] }));
    const result = await generateClues(AI_ONLY, 2, 'Easy');
    expect(result.clues.map(c => c.text)).toEqual(['One', 'Two']);
    expect(result.warning).toBeUndefined();
  });

  it('warns about a partial result instead of inventing placeholder clues', async () => {
    mockFetch(() => json({ clues: ['One'] }));
    const result = await generateClues(AI_ONLY, 3, 'Easy');
    expect(result.clues.map(c => c.text)).toEqual(['One']);
    expect(result.warning).toBe('Only 1 of 3 clues were available for this category.');
  });

  it('reports a rate limit with the retry delay and adds no clues', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '33' } }));
    const result = await generateClues(AI_ONLY, 5, 'Easy');
    expect(result.clues).toEqual([]);
    expect(result.warning).toBe('Too many clue requests right now. Try again in 33 seconds. No clues were added.');
  });

  it('handles a rate limit without a usable Retry-After header', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json({}, { status: 429, headers: { 'Retry-After': 'soon' } }));
    const result = await generateClues(AI_ONLY, 5, 'Easy');
    expect(result.warning).toContain('Try again in a minute.');
  });

  it('reports an unconfigured AI (503)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json({}, { status: 503 }));
    const result = await generateClues(AI_ONLY, 5, 'Easy');
    expect(result.warning).toBe('AI clues are not available right now. No clues were added.');
  });

  it('reports a network failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => { throw new TypeError('Failed to fetch'); });
    const result = await generateClues(AI_ONLY, 5, 'Easy');
    expect(result.clues).toEqual([]);
    expect(result.warning).toBe("Couldn't reach the AI clue generator. No clues were added.");
  });

  it('keeps the built-in clues it found and says how many were added when the AI top-up fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json({}, { status: 503 }));
    // Leave 10 built-in clues unused so the built-ins cover only part of the request
    const category = Object.keys(PREDEFINED_CLUES)[0];
    const alreadyInGame = PREDEFINED_CLUES[category].slice(10);
    const result = await generateClues(category, 15, 'Easy', alreadyInGame);
    expect(result.clues).toHaveLength(10);
    expect(result.warning).toBe('AI clues are not available right now. Only 10 of 15 clues were added.');
  });

  it('never asks the API for more clues than it accepts in one request', async () => {
    const fetchFn = mockFetch(() => json({ clues: [] }));
    await generateClues(AI_ONLY, 100, 'Easy');
    const body = JSON.parse((fetchFn.mock.calls[0] as any)[1].body);
    expect(body.count).toBe(MAX_CLUES_PER_REQUEST);
  });

  it('turns a blank or out-of-range amount into a valid one', () => {
    expect(clampClueCount(NaN)).toBe(20);
    expect(clampClueCount(0)).toBe(1);
    expect(clampClueCount(500)).toBe(MAX_CLUES_PER_REQUEST);
  });

  it('explains a rejected request (400) instead of blaming the network', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json({}, { status: 400 }));
    const result = await generateClues(AI_ONLY, 5, 'Easy');
    expect(result.warning).toBe('The clue request was invalid. No clues were added.');
  });

  it('never emits "Fallback Clue" placeholders', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json({}, { status: 500 }));
    const result = await generateClues(AI_ONLY, 5, 'Easy');
    expect(JSON.stringify(result)).not.toContain('Fallback Clue');
  });
});
