// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  ALREADY_CONNECTED_MESSAGE,
  ALREADY_EXISTS_MESSAGE,
  JOIN_ERROR_MESSAGES,
  applyJoin,
  applyKick,
  applyPlayerAction,
  applyTimerTick,
  applyTurnAction,
  clampPointsToWin,
  describeResult,
  hydrateState,
  winningTeams,
  isFatalJoinError,
  calculateNextTurn,
  checkJoinToken,
  clampRoundTime,
  createInitialState,
  MAX_ROUND_TIME,
  MIN_ROUND_TIME,
  startPlaying,
  redactStateFor,
  sanitizeJoinPayload,
} from './network';
import { AVATAR_STYLES, INITIAL_ROUND_TIME } from '../constants';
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

  it('skips a team that has no players', () => {
    const state = playingState();
    state.teams[1] = { ...state.teams[1], playerIds: [] };
    const next = calculateNextTurn(state, true);
    expect(next.currentTurn?.teamId).toBe(state.teams[0].id);
    expect(next.currentTurn?.actorId).toBe('a2');
    expect(next.teams[0].score).toBe(1);
  });

  it('ends the game when no team has players left', () => {
    const state = playingState();
    state.teams = state.teams.map(t => ({ ...t, playerIds: [] }));
    const next = calculateNextTurn(state, false);
    expect(next.phase).toBe(GamePhase.FINISHED);
    expect(next.currentTurn).toBeNull();
  });

  it('never starts a turn shorter than the minimum round time', () => {
    const state = playingState();
    state.settings.roundTime = 0;
    expect(calculateNextTurn(state, false).currentTurn?.timeLeft).toBe(MIN_ROUND_TIME);
  });
});

describe('startPlaying', () => {
  const lobbyWith = (counts: number[]): GameState => {
    const base = createInitialState('ROOM1234');
    const teams = counts.map((n, i) => ({
      ...(base.teams[i] ?? { ...base.teams[0], id: `t${i}` }),
      playerIds: Array.from({ length: n }, (_, j) => `p${i}-${j}`),
    }));
    return { ...base, phase: GamePhase.SETUP, teams };
  };

  it('starts with the first team that has players and advances its rotation', () => {
    const state = lobbyWith([0, 2, 1]);
    const next = startPlaying(state);
    expect(next.phase).toBe(GamePhase.PLAYING);
    expect(next.currentTurn).toMatchObject({ teamId: state.teams[1].id, actorId: 'p1-0', roundNumber: 1, clue: null, isActive: false });
    expect(next.teams[1].nextPlayerIndex).toBe(1);
  });

  it('does nothing unless at least two teams have players', () => {
    const state = lobbyWith([3, 0]);
    expect(startPlaying(state)).toBe(state);
  });
});

describe('clampRoundTime', () => {
  it('keeps the round time within limits and replaces a blank value', () => {
    expect(clampRoundTime(0)).toBe(MIN_ROUND_TIME);
    expect(clampRoundTime(5000)).toBe(MAX_ROUND_TIME);
    expect(clampRoundTime(45)).toBe(45);
    expect(clampRoundTime(NaN)).toBe(INITIAL_ROUND_TIME);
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

const joiner = (id: string) => ({ id, name: id, avatarSeed: 's', avatarStyle: 'bottts', isHost: false });

describe('applyJoin', () => {
  it('adds a new player to the smallest team', () => {
    const lobby = createInitialState('ROOM1234');
    const { state, error } = applyJoin(lobby, joiner('p1'));
    expect(error).toBeUndefined();
    expect(state.players.map(p => p.id)).toEqual(['p1']);
    expect(state.teams[0].playerIds).toEqual(['p1']);

    const second = applyJoin(state, joiner('p2')).state;
    expect(second.teams[1].playerIds).toEqual(['p2']);
    expect(second.players.find(p => p.id === 'p2')?.teamId).toBe(second.teams[1].id);
  });

  it('does not mutate the previous state', () => {
    const lobby = createInitialState('ROOM1234');
    const snapshot = JSON.parse(JSON.stringify(lobby));
    applyJoin(lobby, joiner('p1'));
    expect(lobby).toEqual(snapshot);
  });

  it('keeps the team of a returning player, updating the rest', () => {
    const state = playingState();
    const rejoin = { ...joiner('a1'), name: 'Renamed' };
    const { state: next, error } = applyJoin(state, rejoin);
    expect(error).toBeUndefined();
    const a1 = next.players.find(p => p.id === 'a1')!;
    expect(a1.name).toBe('Renamed');
    expect(a1.isHost).toBe(false);
    expect(a1.teamId).toBe(state.teams[0].id);
    expect(next.players).toHaveLength(state.players.length);
    expect(next.teams[0].playerIds).toEqual(['a1', 'a2']);
  });

  it("refuses a join that uses the host's id", () => {
    const state = playingState();
    state.players.push({ id: 'host', name: 'Host', avatarSeed: 's', avatarStyle: 'bottts', isHost: true });
    const { state: next, error } = applyJoin(state, joiner('host'));
    expect(error).toBe('HOST_ID');
    expect(next).toBe(state);
    expect(isFatalJoinError(JOIN_ERROR_MESSAGES.HOST_ID)).toBe(true);
  });

  it('rejects new players when locked but lets returning players back in', () => {
    const state = playingState();
    state.settings.isLocked = true;
    const blocked = applyJoin(state, joiner('newbie'));
    expect(blocked.error).toBe('LOCKED');
    expect(blocked.state).toBe(state);
    expect(applyJoin(state, joiner('a1')).error).toBeUndefined();
  });

  it('rejects new players when full but lets returning players back in', () => {
    const state = playingState();
    const blocked = applyJoin(state, joiner('newbie'), 3);
    expect(blocked.error).toBe('FULL');
    expect(blocked.state).toBe(state);
    expect(applyJoin(state, joiner('a1'), 3).error).toBeUndefined();
  });
});

describe('checkJoinToken', () => {
  it('reports unknown ids as new', () => {
    expect(checkJoinToken({}, 'p1', 'tok-12345')).toBe('new');
  });

  it('matches the recorded token and rejects any other', () => {
    const tokens = { p1: 'tok-12345' };
    expect(checkJoinToken(tokens, 'p1', 'tok-12345')).toBe('match');
    expect(checkJoinToken(tokens, 'p1', 'other-token')).toBe('mismatch');
  });

  it('does not treat inherited object keys as recorded tokens', () => {
    expect(checkJoinToken({}, 'constructor', 'tok-12345')).toBe('new');
    expect(checkJoinToken({}, '__proto__', 'tok-12345')).toBe('new');
  });
});

describe('applyTurnAction', () => {
  const beforeReveal = (): GameState => {
    const s = playingState();
    return { ...s, currentTurn: { ...s.currentTurn!, clue: null, isActive: false } };
  };

  it('reveals a pending clue chosen by the random source', () => {
    expect(applyTurnAction(beforeReveal(), 'REVEAL_CLUE', undefined, () => 0.99).currentTurn?.clue?.id).toBe('c2');
  });

  it('ends the game when there is no clue left to reveal', () => {
    const state = beforeReveal();
    state.clues = state.clues.map(c => ({ ...c, status: 'used' as const }));
    expect(applyTurnAction(state, 'REVEAL_CLUE').phase).toBe(GamePhase.FINISHED);
  });

  it('starts the timer once', () => {
    const started = applyTurnAction(beforeReveal(), 'START_TIMER');
    expect(started.currentTurn?.isActive).toBe(true);
    expect(applyTurnAction(started, 'START_TIMER')).toBe(started);
  });

  it('marks a result only after a clue was revealed', () => {
    const state = beforeReveal();
    expect(applyTurnAction(state, 'MARK_RESULT', { success: true })).toBe(state);
    expect(applyTurnAction(playingState(), 'MARK_RESULT', { success: true }).teams[0].score).toBe(1);
  });

  it("marks a result for the host even when actors can't", () => {
    const state = playingState();
    state.settings.allowPlayerControl = false;
    expect(applyTurnAction(state, 'MARK_RESULT', { success: true }).teams[0].score).toBe(1);
    expect(applyPlayerAction(state, 'a1', 'MARK_RESULT', { success: true })).toBe(state);
  });

  it('does nothing outside play or for unknown actions', () => {
    const lobby = createInitialState('ROOM1234');
    expect(applyTurnAction(lobby, 'START_TIMER')).toBe(lobby);
    const state = playingState();
    expect(applyTurnAction(state, 'DROP_TABLE')).toBe(state);
  });
});

describe('applyTimerTick', () => {
  it('counts down while the timer runs', () => {
    expect(applyTimerTick(playingState()).currentTurn?.timeLeft).toBe(9);
  });

  it('does nothing while the timer is stopped', () => {
    const state = playingState();
    state.currentTurn!.isActive = false;
    expect(applyTimerTick(state)).toBe(state);
  });

  it('passes the turn without a point when time runs out', () => {
    const state = playingState();
    state.currentTurn!.timeLeft = 1;
    const next = applyTimerTick(state);
    expect(next.currentTurn?.teamId).toBe(state.teams[1].id);
    expect(next.teams[0].score).toBe(0);
  });
});

describe('points to win', () => {
  it('ends the game on the point that reaches the target', () => {
    const state = playingState();
    state.settings.pointsToWin = 3;
    state.teams[0].score = 2;
    const next = calculateNextTurn(state, true);
    expect(next.phase).toBe(GamePhase.FINISHED);
    expect(next.teams[0].score).toBe(3);
    expect(next.currentTurn).toBeNull();
  });

  it('keeps playing below the target and with no target', () => {
    const state = playingState();
    state.settings.pointsToWin = 3;
    state.teams[0].score = 1;
    expect(calculateNextTurn(state, true).phase).toBe(GamePhase.PLAYING);

    state.settings.pointsToWin = 0;
    state.teams[0].score = 99;
    expect(calculateNextTurn(state, true).phase).toBe(GamePhase.PLAYING);
  });

  it('clamps the target from a form field', () => {
    expect(clampPointsToWin(NaN)).toBe(0);
    expect(clampPointsToWin(-3)).toBe(0);
    expect(clampPointsToWin(1000)).toBe(100);
    expect(clampPointsToWin(7)).toBe(7);
  });

  it('gives games saved before the target existed no target', () => {
    const initial = createInitialState('ROOM1234');
    const legacy = { ...playingState(), settings: { ...playingState().settings, roundsToWin: 5 } as any };
    delete legacy.settings.pointsToWin;
    const restored = hydrateState(JSON.parse(JSON.stringify(legacy)), initial);
    expect(restored.settings.pointsToWin).toBe(0);
    expect('roundsToWin' in restored.settings).toBe(false);
  });

  it('keeps a saved target', () => {
    const saved = playingState();
    saved.settings.pointsToWin = 4;
    expect(hydrateState(JSON.parse(JSON.stringify(saved)), createInitialState('ROOM1234')).settings.pointsToWin).toBe(4);
  });
});

describe('game results', () => {
  const teams = (scores: number[]) =>
    scores.map((score, i) => ({ id: `t${i}`, name: `Team ${i}`, color: 'bg-red-500', score, playerIds: [], nextPlayerIndex: 0 }));

  it('names the winner, a tie, or nobody', () => {
    expect(describeResult(teams([3, 1]))).toBe('Team 0 wins!');
    expect(describeResult(teams([2, 2, 1]))).toBe("It's a tie between Team 0 and Team 1!");
    expect(describeResult(teams([0, 0]))).toBe('No points scored');
    expect(winningTeams(teams([0, 0]))).toEqual([]);
  });
});

describe('applyPlayerAction', () => {
  const noClue = () => {
    const s = playingState();
    s.currentTurn!.clue = null;
    s.currentTurn!.isActive = false;
    return s;
  };

  it('ignores every action from a player who is not the actor', () => {
    for (const action of ['REVEAL_CLUE', 'START_TIMER', 'MARK_RESULT']) {
      const state = playingState();
      expect(applyPlayerAction(state, 'a2', action, { success: true })).toBe(state);
      expect(applyPlayerAction(state, 'b1', action, { success: true })).toBe(state);
    }
  });

  it('ignores actions outside the PLAYING phase', () => {
    const state = { ...playingState(), phase: GamePhase.SETUP };
    expect(applyPlayerAction(state, 'a1', 'MARK_RESULT', { success: true })).toBe(state);
  });

  it('ignores actions when there is no current turn', () => {
    const state = { ...playingState(), currentTurn: null };
    expect(applyPlayerAction(state, 'a1', 'START_TIMER')).toBe(state);
  });

  it('ignores unknown actions', () => {
    const state = playingState();
    expect(applyPlayerAction(state, 'a1', 'DROP_TABLE')).toBe(state);
  });

  it('reveals a pending clue chosen by the injected rng', () => {
    const state = noClue();
    expect(applyPlayerAction(state, 'a1', 'REVEAL_CLUE', undefined, () => 0).currentTurn?.clue?.id).toBe('c1');
    expect(applyPlayerAction(state, 'a1', 'REVEAL_CLUE', undefined, () => 0.99).currentTurn?.clue?.id).toBe('c2');
  });

  it('does not reveal a second clue in the same turn', () => {
    const state = playingState();
    expect(applyPlayerAction(state, 'a1', 'REVEAL_CLUE')).toBe(state);
  });

  it('finishes the game when no pending clues remain', () => {
    const state = noClue();
    state.clues = state.clues.map(c => ({ ...c, status: 'used' as const }));
    expect(applyPlayerAction(state, 'a1', 'REVEAL_CLUE').phase).toBe(GamePhase.FINISHED);
  });

  it('starts the timer once', () => {
    const state = noClue();
    const started = applyPlayerAction(state, 'a1', 'START_TIMER');
    expect(started.currentTurn?.isActive).toBe(true);
    expect(applyPlayerAction(started, 'a1', 'START_TIMER')).toBe(started);
  });

  it('scores on MARK_RESULT success and advances the turn', () => {
    const next = applyPlayerAction(playingState(), 'a1', 'MARK_RESULT', { success: true });
    expect(next.teams[0].score).toBe(1);
    expect(next.currentTurn?.actorId).toBe('b1');
  });

  it('only counts success when it is exactly true', () => {
    for (const success of ['true', 1, {}, undefined]) {
      const next = applyPlayerAction(playingState(), 'a1', 'MARK_RESULT', { success });
      expect(next.teams[0].score).toBe(0);
    }
  });

  it('refuses MARK_RESULT before a clue is revealed', () => {
    const state = noClue();
    expect(applyPlayerAction(state, 'a1', 'MARK_RESULT', { success: true })).toBe(state);
  });

  it('refuses MARK_RESULT when player control is disabled', () => {
    const state = playingState();
    state.settings.allowPlayerControl = false;
    expect(applyPlayerAction(state, 'a1', 'MARK_RESULT', { success: true })).toBe(state);
  });
});

describe('applyKick', () => {
  it('removes the player from the roster and their team', () => {
    const next = applyKick(playingState(), 'b1');
    expect(next.players.map(p => p.id)).toEqual(['a1', 'a2']);
    expect(next.teams[1].playerIds).toEqual([]);
  });

  it('leaves the turn alone when the kicked player is not acting', () => {
    const state = playingState();
    expect(applyKick(state, 'a2').currentTurn).toEqual(state.currentTurn);
  });

  it('hands a revealed, running turn to the next teammate with a fresh timer', () => {
    const state = playingState(); // a1 acting with "Titanic" revealed, 10s left, timer running
    const next = applyKick(state, 'a1');
    expect(next.currentTurn).toEqual({
      ...state.currentTurn,
      actorId: 'a2',
      clue: null,
      timeLeft: state.settings.roundTime,
      isActive: false,
    });
    expect(next.teams[0].playerIds).toEqual(['a2']);
    expect(next.teams[0].score).toBe(0);
  });

  it('retires the clue the kicked actor saw', () => {
    const next = applyKick(playingState(), 'a1');
    expect(next.clues.find(c => c.id === 'c1')?.status).toBe('skipped');
    expect(next.clues.find(c => c.id === 'c2')?.status).toBe('pending');
  });

  it('keeps the deck unchanged when no clue was revealed', () => {
    const state = playingState();
    state.currentTurn = { ...state.currentTurn!, clue: null, isActive: false, timeLeft: 0 };
    const next = applyKick(state, 'a1');
    expect(next.clues).toEqual(state.clues);
    expect(next.currentTurn?.timeLeft).toBe(state.settings.roundTime);
  });

  it('can be played on after the kick: the new actor reveals, starts and scores', () => {
    let s = applyKick(playingState(), 'a1');
    s = applyPlayerAction(s, 'a2', 'REVEAL_CLUE', undefined, () => 0);
    expect(s.currentTurn?.clue?.id).toBe('c2'); // c1 was retired
    s = applyPlayerAction(s, 'a2', 'START_TIMER');
    expect(s.currentTurn?.isActive).toBe(true);
    s = applyPlayerAction(s, 'a2', 'MARK_RESULT', { success: true });
    expect(s.teams[0].score).toBe(1);
    expect(s.currentTurn?.actorId).toBe('b1');
  });

  it('passes the turn to the next team when the actor was their team\'s last player', () => {
    const state = playingState();
    state.currentTurn = { ...state.currentTurn!, teamId: state.teams[1].id, actorId: 'b1' };
    const next = applyKick(state, 'b1');
    expect(next.currentTurn).toMatchObject({
      teamId: state.teams[0].id,
      actorId: 'a2',
      clue: null,
      isActive: false,
      timeLeft: state.settings.roundTime,
    });
    expect(next.teams.every(t => t.score === 0)).toBe(true);
    expect(next.clues.find(c => c.id === 'c1')?.status).toBe('skipped');
  });

  it('keeps the rotation on the same next player when an earlier teammate is removed', () => {
    const state = playingState();
    state.players.push({ id: 'a3', name: 'A3', avatarSeed: 's', avatarStyle: 'bottts', isHost: false, teamId: state.teams[0].id });
    // a2 is acting; a3 is next (index 2)
    state.teams[0] = { ...state.teams[0], playerIds: ['a1', 'a2', 'a3'], nextPlayerIndex: 2 };
    state.currentTurn = { ...state.currentTurn!, actorId: 'a2' };
    const next = applyKick(state, 'a1');
    expect(next.teams[0].playerIds).toEqual(['a2', 'a3']);
    expect(next.teams[0].playerIds[next.teams[0].nextPlayerIndex]).toBe('a3');
  });

  it('does not mutate the input state', () => {
    const state = playingState();
    const snapshot = JSON.parse(JSON.stringify(state));
    applyKick(state, 'a1');
    expect(state).toEqual(snapshot);
  });
});

describe('isFatalJoinError', () => {
  it('stops reconnecting for refusals that will not clear by themselves', () => {
    expect(isFatalJoinError(JOIN_ERROR_MESSAGES.LOCKED)).toBe(true);
    expect(isFatalJoinError(JOIN_ERROR_MESSAGES.FULL)).toBe(true);
    expect(isFatalJoinError(ALREADY_EXISTS_MESSAGE)).toBe(true);
  });

  it('keeps reconnecting while the previous connection is still held', () => {
    expect(isFatalJoinError(ALREADY_CONNECTED_MESSAGE)).toBe(false);
  });
});
