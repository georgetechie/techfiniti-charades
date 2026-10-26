// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { calculateNextTurn, createInitialState, redactStateFor, sanitizeJoinPayload } from './network';
import { AVATAR_STYLES } from '../constants';
import { GamePhase, GameState } from '../types';

const playingState = (): GameState => {
  const base = createInitialState('ROOM1234');
  const [t1, t2] = base.teams;
  return {
    ...base,
    phase: GamePhase.PLAYING,
    players: [
      { id: 'a1', name: 'A1', avatarSeed: 's', avatarStyle: 'bottts', isHost: false, teamId: t1.id },
      { id: 'a2', name: 'A2', avatarSeed: 's', avatarStyle: 'bottts', isHost: false, teamId: t1.id },
      { id: 'b1', name: 'B1', avatarSeed: 's', avatarStyle: 'bottts', isHost: false, teamId: t2.id },
    ],
    teams: [
      // a1 is already acting, mirroring how HostView advances the index when starting the game
      { ...t1, playerIds: ['a1', 'a2'], nextPlayerIndex: 1 },
      { ...t2, playerIds: ['b1'] },
    ],
    clues: [
      { id: 'c1', text: 'Titanic', status: 'pending' },
      { id: 'c2', text: 'Jaws', status: 'pending' },
    ],
    currentTurn: {
      teamId: t1.id,
      actorId: 'a1',
      clue: { id: 'c1', text: 'Titanic', status: 'pending' },
      timeLeft: 10,
      isActive: true,
      roundNumber: 1,
    },
  };
};

describe('calculateNextTurn', () => {
  it('awards a point to the current team on success only', () => {
    const win = calculateNextTurn(playingState(), true);
    expect(win.teams[0].score).toBe(1);
    expect(win.teams[1].score).toBe(0);

    const fail = calculateNextTurn(playingState(), false);
    expect(fail.teams[0].score).toBe(0);
  });

  it('marks the played clue as used', () => {
    const next = calculateNextTurn(playingState(), true);
    expect(next.clues.find(c => c.id === 'c1')?.status).toBe('used');
    expect(next.clues.find(c => c.id === 'c2')?.status).toBe('pending');
  });

  it('rotates to the other team and resets the turn', () => {
    const state = playingState();
    const next = calculateNextTurn(state, true);
    expect(next.currentTurn).toMatchObject({
      teamId: state.teams[1].id,
      actorId: 'b1',
      clue: null,
      isActive: false,
      timeLeft: state.settings.roundTime,
      roundNumber: 2,
    });
  });

  it('cycles through each team\'s players across turns', () => {
    let s = playingState();
    const actors: string[] = [s.currentTurn!.actorId];
    for (let i = 0; i < 4; i++) {
      s = calculateNextTurn(s, false);
      actors.push(s.currentTurn!.actorId);
    }
    // team A played a1 first, so its next actor is a2, then back to a1
    expect(actors).toEqual(['a1', 'b1', 'a2', 'b1', 'a1']);
  });

  it('returns state unchanged when there is no current turn', () => {
    const state = { ...playingState(), currentTurn: null };
    expect(calculateNextTurn(state, true)).toBe(state);
  });

  it('returns state unchanged when the current team no longer exists', () => {
    const state = playingState();
    state.currentTurn!.teamId = 'gone';
    expect(calculateNextTurn(state, true)).toBe(state);
  });

  it('does not mutate the input state', () => {
    const state = playingState();
    const snapshot = JSON.parse(JSON.stringify(state));
    calculateNextTurn(state, true);
    expect(state).toEqual(snapshot);
  });

  // Documents a known edge case: a team with no players yields an undefined actor.
  it('produces an undefined actor when the next team is empty', () => {
    const state = playingState();
    state.teams[1] = { ...state.teams[1], playerIds: [] };
    expect(calculateNextTurn(state, true).currentTurn?.actorId).toBeUndefined();
  });
});

describe('redactStateFor', () => {
  it('shows the clue text only to the current actor', () => {
    const state = playingState();
    expect(redactStateFor(state, 'a1').currentTurn?.clue?.text).toBe('Titanic');
    expect(redactStateFor(state, 'a2').currentTurn?.clue?.text).toBe('');
    expect(redactStateFor(state, 'b1').currentTurn?.clue?.text).toBe('');
  });

  it('never exposes the deck text, even to the actor', () => {
    const state = playingState();
    for (const id of ['a1', 'a2', 'b1', undefined]) {
      const view = redactStateFor(state, id);
      expect(view.clues.map(c => c.text)).toEqual(['', '']);
      expect(view.clues.map(c => c.status)).toEqual(['pending', 'pending']);
    }
  });

  it('gives unbound connections no clue text', () => {
    const view = redactStateFor(playingState(), undefined);
    expect(view.currentTurn?.clue?.text).toBe('');
    expect(JSON.stringify(view)).not.toContain('Titanic');
    expect(JSON.stringify(view)).not.toContain('Jaws');
  });

  it('keeps a null clue null and leaves other fields intact', () => {
    const state = playingState();
    state.currentTurn!.clue = null;
    const view = redactStateFor(state, 'b1');
    expect(view.currentTurn?.clue).toBeNull();
    expect(view.teams).toEqual(state.teams);
    expect(view.players).toEqual(state.players);
  });

  it('handles a state with no current turn', () => {
    const state = { ...playingState(), currentTurn: null };
    expect(redactStateFor(state, 'a1').currentTurn).toBeNull();
  });

  it('does not mutate the host state', () => {
    const state = playingState();
    redactStateFor(state, 'b1');
    expect(state.clues[0].text).toBe('Titanic');
    expect(state.currentTurn!.clue!.text).toBe('Titanic');
  });
});

describe('sanitizeJoinPayload', () => {
  const valid = { id: 'p1', name: 'Alice', avatarSeed: 'seed', avatarStyle: AVATAR_STYLES[1] };

  it('accepts a valid payload', () => {
    expect(sanitizeJoinPayload(valid)).toEqual({ ...valid, isHost: false });
  });

  it('never trusts isHost or extra fields from the wire', () => {
    const result = sanitizeJoinPayload({ ...valid, isHost: true, teamId: 'x', evil: 1 });
    expect(result).toEqual({ ...valid, isHost: false });
  });

  it('rejects non-objects and missing or mistyped fields', () => {
    for (const bad of [null, undefined, 'str', 42, [], {}]) {
      expect(sanitizeJoinPayload(bad)).toBeNull();
    }
    expect(sanitizeJoinPayload({ ...valid, id: 5 })).toBeNull();
    expect(sanitizeJoinPayload({ ...valid, id: '' })).toBeNull();
    expect(sanitizeJoinPayload({ ...valid, name: 5 })).toBeNull();
    expect(sanitizeJoinPayload({ ...valid, avatarSeed: null })).toBeNull();
  });

  it('rejects blank names and over-long ids', () => {
    expect(sanitizeJoinPayload({ ...valid, name: '   ' })).toBeNull();
    expect(sanitizeJoinPayload({ ...valid, id: 'x'.repeat(65) })).toBeNull();
  });

  it('trims and caps name and seed length', () => {
    const result = sanitizeJoinPayload({ ...valid, name: `  ${'n'.repeat(100)}  `, avatarSeed: 's'.repeat(500) });
    expect(result?.name).toBe('n'.repeat(30));
    expect(result?.avatarSeed).toBe('s'.repeat(64));
  });

  it('falls back to the default style for unknown styles', () => {
    expect(sanitizeJoinPayload({ ...valid, avatarStyle: '../../evil' })?.avatarStyle).toBe(AVATAR_STYLES[0]);
    expect(sanitizeJoinPayload({ ...valid, avatarStyle: undefined })?.avatarStyle).toBe(AVATAR_STYLES[0]);
  });
});
