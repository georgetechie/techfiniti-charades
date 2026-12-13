# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm ci                         # install (CI uses ci, not install)
npm run dev                    # Vite on :3000 (frontend only; /api/clues is not served)
npm run dev:api                # Pages Functions on :8788 proxying Vite — open http://localhost:8788
npm test                       # vitest run (all tests)
npx vitest run services/network.test.ts -t "applyJoin"   # one file / one test name
npx tsc --noEmit               # typecheck the app (root tsconfig EXCLUDES functions/)
npx tsc --noEmit -p functions  # typecheck the Pages Function
npm run build                  # vite build -> dist/
```

No linter is configured. CI (`.github/workflows/deploy.yml`) runs both typechecks, tests and build on every push to `main`, then deploys `dist` to the Cloudflare Pages project `charades-ai-party`.

AI clues need `GEMINI_API_KEY` in `.dev.vars` locally (a Cloudflare Pages secret in production). Without it `/api/clues` returns 503 and only the built-in clue lists work.

## Layout

There is no `src/`: app code sits at the repo root (`App.tsx`, `types.ts`, `constants.ts`, `views/`, `components/`, `services/`, `data/`). `@/` is aliased to the root. `functions/api/clues.ts` is the only server code (a Cloudflare Pages Function).

## Architecture

**Three modes, picked in `App.tsx`** (no router): HOST, PLAYER, SINGLE. All share `GameState` from `types.ts`. Only hosting survives a reload: `services/session.ts` keeps the room code and host player in `sessionStorage` (per tab, so other tabs can join as players), and `useHostGame` restores the game from localStorage. A reload as a player or in single-device mode returns to the landing page.

**Online mode is host-authoritative peer-to-peer.** `services/network.ts` holds both hooks:
- `useHostGame` (HostView): the host's browser *is* the server. It owns `GameState`, registers on the public PeerJS broker as `charades-genai-party-2025-<roomCode>`, and after every state change sends each connection its own view through `redactStateFor` (clue text only goes to the current actor; the deck text is never sent). The 1-second round timer runs on the host and drives a broadcast each tick.
- `usePlayerGame` (PlayerView): connects to the host's peer id, sends `PLAYER_JOIN` / `REQUEST_STATE` / `PLAYER_ACTION`, and replaces its state with each `STATE_UPDATE`. A 2-second heartbeat plus visibility/focus handlers reconnect.

Security rules the host code relies on; keep them when changing it:
- A player's identity is the connection→player-id map (`connPlayerRef`), never a `playerId` in a message.
- Join data goes through `sanitizeJoinPayload` (whitelists fields, never trusts `isHost`).
- A connection can join as one player only; a second `PLAYER_JOIN` with another id is ignored.
- Kicks go through the hook's `kickPlayer`, which records the id (localStorage `host_kicked_<roomCode>`, outside `GameState`) so the player can't rejoin.
- A per-device join token (localStorage `charades_token_<id>`, checked by `checkJoinToken`) stops someone reusing a visible player id. Tokens are kept outside `GameState` because state is broadcast.
- The 8-character room code (CSPRNG, in `Landing.tsx`) is the only secret needed to join.

The game rules are **pure exported functions** in `network.ts` (`applyJoin`, `applyKick`, `startPlaying`, `applyTurnAction`, `applyTimerTick`, `applyPlayerAction`, `calculateNextTurn`, `createInitialState`, `hydrateState`, `redactStateFor`), tested in `network.test.ts`. Put new host-side rules there, not inside the hooks or views. `applyTurnAction` holds the turn rules (reveal, start timer, mark result) with no authorization; `HostView` and `SingleDeviceView` call it for their own buttons, and `applyPlayerAction` calls it after checking that the sender is the current actor (and, for results, that `allowPlayerControl` is on). `settings.pointsToWin` ends the game in `calculateNextTurn`; 0 means no limit.

**Single-device mode** (`SingleDeviceView`) uses no network. It reuses `createInitialState` and `calculateNextTurn` by giving each team one placeholder player as its "actor".

**Clue pipeline:** `services/geminiService.ts` `generateClues()` first draws from `data/clues.ts` (`PREDEFINED_CLUES`), then POSTs to `/api/clues` for any shortfall. It returns `{ clues, warning? }`; on failure it returns fewer clues and a user-facing warning, never placeholder text. `functions/api/clues.ts` builds the prompt on the server (so the endpoint can't be used as a general Gemini relay), validates input (`count` 1–50, difficulty Easy/Medium/Hard, at most 10 avoid items), and rate-limits before calling Gemini (10 requests per minute per IP, 600 per hour overall).

**`services/rateLimit.ts` and `services/clueText.ts` are imported by both the Pages Function and the tests.** Keep them free of DOM and Workers types. It uses per-isolate memory by default; when a `RATE_LIMIT_KV` KV binding exists it uses KV and falls back to memory if KV throws.

## Conventions and gotchas

- Tailwind is **v4** via `@tailwindcss/postcss`; theme tokens (`brand-*`, `dark-*`, custom animations) live in the `@theme` block in `index.css`. `tailwind.config.js` is a v3 leftover that v4 does not load, so edit `index.css`.
- Team colors are stored as class strings (`'bg-red-500'`) and turned into others at runtime with `.replace('bg-', 'text-')`. Tailwind only generates classes it finds written out in full in the source, so any new color needs both its `bg-` and `text-` class written out in `constants.ts`.
- Tests run in the Node environment; files that need a DOM switch to jsdom with a `// @vitest-environment jsdom` comment. `services/network.hooks.test.ts` tests the hooks against a fake `peerjs` module, rendered with `createRoot` and `act` (no Testing Library); copy that setup for new hook tests.
- After a reload the PeerJS broker can still hold the host's peer id for a few seconds. The host retries on `unavailable-id` (up to `MAX_HOST_ID_RETRIES`), and the same retry covers React StrictMode's double mount in dev.
- Host state is saved to localStorage as `host_state_<roomCode>` / `host_tokens_<roomCode>` / `host_kicked_<roomCode>`; `closeGame` (run when the host exits) removes them. When the shape of `GameState` changes, update `hydrateState` so older saves still load.
