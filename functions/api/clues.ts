// Cloudflare Pages Function: POST /api/clues
// Keeps the Gemini API key server-side. The client only sends game parameters;
// the prompt is built here so this can't be used as a general Gemini relay.

import { checkRateLimit, createKvStore, createMemoryStore, KVLike, withFallback } from '../../services/rateLimit';
import { sanitizeClues } from '../../services/clueText';

interface Env {
  GEMINI_API_KEY?: string;
  // Optional KV namespace. When bound, rate limits are shared across isolates and locations;
  // otherwise counters live in each isolate's memory (best effort).
  RATE_LIMIT_KV?: KVLike;
}

// Each game start asks for one batch of clues, so these are generous for real play.
const PER_IP_LIMIT = 10;
const PER_IP_WINDOW_MS = 60_000;
// Caps total Gemini spend regardless of how many addresses an attacker uses.
const GLOBAL_LIMIT = 600;
const GLOBAL_WINDOW_MS = 60 * 60_000;

const memoryStore = createMemoryStore();

// gemini-2.5-flash was retired for new users (Gemini answered 404 and named this replacement)
const MODEL = 'gemini-3.5-flash-lite';
// Give up on Gemini after this long rather than hold the request open
const UPSTREAM_TIMEOUT_MS = 15_000;
const DIFFICULTIES = ['Easy', 'Medium', 'Hard'];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.GEMINI_API_KEY) {
    return json({ error: 'AI clues are not configured' }, 503);
  }

  // Rate limit before doing any work. CF-Connecting-IP is set by Cloudflare and can't be spoofed by clients.
  const store = env.RATE_LIMIT_KV ? withFallback(createKvStore(env.RATE_LIMIT_KV), memoryStore) : memoryStore;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const perIp = await checkRateLimit(store, `ip:${ip}`, PER_IP_LIMIT, PER_IP_WINDOW_MS);
  const global = perIp.allowed
    ? await checkRateLimit(store, 'global', GLOBAL_LIMIT, GLOBAL_WINDOW_MS)
    : perIp;
  if (!global.allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': String(global.retryAfterSec) },
    });
  }

  let input: any;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const { category, count, difficulty, avoidList } = input ?? {};
  if (
    typeof category !== 'string' || category.length === 0 || category.length > 50 ||
    !Number.isInteger(count) || count < 1 || count > 50 ||
    !DIFFICULTIES.includes(difficulty)
  ) {
    return json({ error: 'Invalid parameters' }, 400);
  }

  const avoid: string[] = Array.isArray(avoidList)
    ? avoidList.filter((t): t is string => typeof t === 'string').slice(0, 10).map(t => t.slice(0, 60))
    : [];
  const avoidNote = avoid.length > 0 ? `Ensure the clues are NOT in this list: ${avoid.join(', ')}...` : '';

  const prompt = category === 'Random'
    ? `Generate ${count} distinct, fun, and varied charades words or phrases from a mix of categories (Movies, Actions, Objects, Persons, etc) with ${difficulty} difficulty. ${avoidNote}. Do not duplicate common ones.`
    : `Generate ${count} distinct and fun charades words or phrases for the category "${category}" with ${difficulty} difficulty. ${avoidNote}. Ensure they are suitable for a party game.`;

  let upstream: Response;
  try {
    upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: 'You are a fun party game moderator helping generate content for Charades.' }],
          },
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: { clues: { type: 'ARRAY', items: { type: 'STRING' } } },
              required: ['clues'],
            },
          },
        }),
      },
    );
  } catch (err) {
    // Network failure or timeout reaching Gemini
    console.error('Gemini request failed', err);
    return json({ error: 'Upstream AI error' }, 502);
  }

  if (!upstream.ok) {
    console.error('Gemini error', upstream.status, await upstream.text());
    return json({ error: 'Upstream AI error' }, 502);
  }

  try {
    const data: any = await upstream.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = JSON.parse(text);
    return json({ clues: sanitizeClues(parsed?.clues, count) });
  } catch {
    return json({ error: 'Bad AI response' }, 502);
  }
};
