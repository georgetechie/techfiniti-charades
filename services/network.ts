
import { useEffect, useRef, useState, useCallback } from 'react';
import { GameState, NetworkMessage, Player, GamePhase, PlayerActionType } from '../types';
import { TEAM_COLORS, INITIAL_ROUND_TIME, AVATAR_STYLES, DEFAULT_POINTS_TO_WIN } from '../constants';
import { v4 as uuidv4 } from 'uuid';
import { Peer, DataConnection } from 'peerjs';

// Prefix to ensure our peer IDs don't collide with other apps on the public server
const APP_PREFIX = 'charades-genai-party-2025';
const getPeerId = (code: string) => `${APP_PREFIX}-${code}`;

const MAX_PLAYERS = 20;
const PERSIST_INTERVAL_MS = 2000;
// After a host reload the PeerJS broker can keep the old page's id registered for a few seconds
export const HOST_ID_RETRY_MS = 2000;
export const MAX_HOST_ID_RETRIES = 15;
export const HOST_RECONNECTING_MESSAGE = 'Lost connection to the server. Reconnecting…';
// Players keep their reconnect loop running between these checks
export const PLAYER_HEARTBEAT_MS = 2000;
// PeerJS doesn't report a connection whose page went away without closing it (a closed tab, a phone
// that lost signal), so players ping on every heartbeat and the host drops a connection silent this long
export const PLAYER_SILENCE_TIMEOUT_MS = 8000;
export const HOST_LIVENESS_CHECK_MS = 2000;
// A connection attempt still not open after this long is abandoned and tried again. An attempt made
// while the host page is reloading can stall without an error, so keep this short.
export const PENDING_CONNECTION_TIMEOUT_MS = 4_000;
// Heartbeats in a row without a connection before the player stops trying (about 2 minutes)
export const PLAYER_MAX_FAILED_ATTEMPTS = 60;
export const HOST_UNREACHABLE_MESSAGE = "Can't reach the host. The game may have ended.";
const MAX_NAME_LENGTH = 30;
const MAX_SEED_LENGTH = 64;

// Per-device secret proving a rejoining client is the player that originally took the slot.
// Player ids are visible to everyone in the game, so they cannot serve as credentials.
const getPlayerToken = (playerId: string): string => {
    const key = `charades_token_${playerId}`;
    try {
        let token = localStorage.getItem(key);
        if (!token) {
            token = uuidv4();
            localStorage.setItem(key, token);
        }
        return token;
    } catch {
        return uuidv4();
    }
};

const isValidToken = (t: unknown): t is string => typeof t === 'string' && t.length >= 8 && t.length <= 128;

// Build a Player from untrusted join data. Only whitelisted fields are copied
// and isHost is never taken from the wire.
export const sanitizeJoinPayload = (raw: any): Player | null => {
    if (!raw || typeof raw !== 'object') return null;
    const { id, name, avatarSeed, avatarStyle } = raw;
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null;
    if (typeof name !== 'string' || typeof avatarSeed !== 'string') return null;
    const trimmedName = name.trim().slice(0, MAX_NAME_LENGTH);
    if (!trimmedName) return null;
    return {
        id,
        name: trimmedName,
        avatarSeed: avatarSeed.slice(0, MAX_SEED_LENGTH),
        avatarStyle: AVATAR_STYLES.includes(avatarStyle) ? avatarStyle : AVATAR_STYLES[0],
        isHost: false,
    };
};

// The state a given player is allowed to see. Clue text is only sent to the
// current actor; everyone else gets the deck with the text blanked so the
// answers can't be read off the wire. Unbound connections see no clues at all.
export const redactStateFor = (state: GameState, playerId?: string): GameState => {
    const turn = state.currentTurn;
    const isActor = !!playerId && !!turn && turn.actorId === playerId;
    return {
        ...state,
        clues: state.clues.map(c => ({ ...c, text: '' })),
        currentTurn: turn && !isActor ? { ...turn, clue: turn.clue ? { ...turn.clue, text: '' } : null } : turn,
    };
};

// Initial state factory
export const createInitialState = (roomCode: string, mode: 'ONLINE' | 'LOCAL' = 'ONLINE'): GameState => ({
    roomCode,
    mode,
    phase: GamePhase.LOBBY,
    players: [],
    teams: [
        { id: uuidv4(), name: `Team ${TEAM_COLORS[0].name}`, color: TEAM_COLORS[0].hex, score: 0, playerIds: [], nextPlayerIndex: 0 },
        { id: uuidv4(), name: `Team ${TEAM_COLORS[1].name}`, color: TEAM_COLORS[1].hex, score: 0, playerIds: [], nextPlayerIndex: 0 },
    ],
    clues: [],
    currentTurn: null,
    settings: {
        isLocked: false,
        roundTime: INITIAL_ROUND_TIME,
        pointsToWin: DEFAULT_POINTS_TO_WIN,
        allowPlayerControl: true, // Default true
        guessingMessage: "GUESS NOW!",
        opposingTeamMessage: "Opposing Team Guessing",
    }
});

// Helper to merge saved state with defaults to handle schema updates/migrations
export const hydrateState = (saved: any, initial: GameState): GameState => {
    if (!saved || typeof saved !== 'object') return initial;
    if (!Array.isArray(saved.players) || !Array.isArray(saved.teams) || !Array.isArray(saved.clues)) return initial;

    // Deep merge settings to ensure new flags (like allowPlayerControl) exist.
    // roundsToWin was stored but never used; it was replaced by pointsToWin.
    const { roundsToWin: _unused, ...savedSettings } = saved.settings || {};
    const mergedSettings = {
        ...initial.settings,
        ...savedSettings
    };

    // Saves from before pointsToWin existed had no target, so don't end those games early
    if (savedSettings.pointsToWin === undefined) {
        mergedSettings.pointsToWin = 0;
    }

    // Ensure allowPlayerControl is explicitly true if it was undefined (legacy saves)
    if (saved.settings && saved.settings.allowPlayerControl === undefined) {
        mergedSettings.allowPlayerControl = true;
    }

    // Ensure new fields in Teams if any (e.g. nextPlayerIndex)
    const mergedTeams = (saved.teams || []).map((t: any) => ({
        ...t,
        nextPlayerIndex: t.nextPlayerIndex ?? 0
    }));

    return {
        ...saved,
        teams: mergedTeams,
        settings: mergedSettings
    };
};

export const MAX_POINTS_TO_WIN = 100;
// Points target from a form field; 0 means play until the clues run out
export const clampPointsToWin = (points: number): number =>
    Number.isFinite(points) ? Math.min(MAX_POINTS_TO_WIN, Math.max(0, Math.round(points))) : 0;

// The teams with the top score, or none if nobody scored
export const winningTeams = (teams: GameState['teams']): GameState['teams'] => {
    const best = Math.max(0, ...teams.map(t => t.score));
    return best === 0 ? [] : teams.filter(t => t.score === best);
};

// One line for the Game Over screens
export const describeResult = (teams: GameState['teams']): string => {
    const winners = winningTeams(teams);
    if (winners.length === 0) return 'No points scored';
    if (winners.length === 1) return `${winners[0].name} wins!`;
    return `It's a tie between ${winners.map(t => t.name).join(' and ')}!`;
};

export const MIN_ROUND_TIME = 10;
export const MAX_ROUND_TIME = 300;
// Round time from a form field: a blank or tiny value would end every turn on its first tick
export const clampRoundTime = (seconds: number): number =>
    Number.isFinite(seconds) ? Math.min(MAX_ROUND_TIME, Math.max(MIN_ROUND_TIME, Math.round(seconds))) : INITIAL_ROUND_TIME;

// Index of the first team at or after `from` (wrapping) that has players, or -1 if none has
const nextTeamWithPlayers = (teams: GameState['teams'], from: number): number => {
    for (let i = 0; i < teams.length; i++) {
        const idx = (from + i) % teams.length;
        if (teams[idx].playerIds.length > 0) return idx;
    }
    return -1;
};

// Hand the turn to the team at `teamIdx` (which must have players) and advance its rotation
const turnForTeam = (
    state: GameState,
    teamIdx: number,
    roundNumber: number,
): Pick<GameState, 'teams' | 'currentTurn'> => {
    const team = state.teams[teamIdx];
    const playerIndex = team.nextPlayerIndex < team.playerIds.length ? team.nextPlayerIndex : 0;
    return {
        teams: state.teams.map((t, idx) =>
            idx === teamIdx ? { ...t, nextPlayerIndex: (playerIndex + 1) % t.playerIds.length } : t
        ),
        currentTurn: {
            teamId: team.id,
            actorId: team.playerIds[playerIndex],
            clue: null,
            timeLeft: clampRoundTime(state.settings.roundTime),
            isActive: false,
            roundNumber,
        },
    };
};

// Start the first turn. Returns `prev` unchanged unless at least two teams have players.
export const startPlaying = (prev: GameState): GameState => {
    if (prev.teams.filter(t => t.playerIds.length > 0).length < 2) return prev;
    const first = nextTeamWithPlayers(prev.teams, 0);
    return { ...prev, phase: GamePhase.PLAYING, ...turnForTeam(prev, first, 1) };
};

// Shared Logic for advancing turn
export const calculateNextTurn = (prev: GameState, success: boolean): GameState => {
    if (!prev.currentTurn) return prev;

    // 1. Scoring: Only award points to the CURRENT team if SUCCESS is true.
    const newTeams = prev.teams.map(t =>
        (success && t.id === prev.currentTurn!.teamId)
            ? { ...t, score: t.score + 1 }
            : t
    );

    // 2. Mark clue as used
    const newClues = prev.clues.map(c =>
        c.id === prev.currentTurn!.clue?.id
            ? { ...c, status: 'used' as const }
            : c
    );

    // 3. Rotate to Next Team/Player
    const currentTeamIdx = prev.teams.findIndex(t => t.id === prev.currentTurn!.teamId);
    if (currentTeamIdx === -1) return prev;

    const scored: GameState = { ...prev, teams: newTeams, clues: newClues };

    // The point that reaches the target ends the game
    const target = prev.settings.pointsToWin;
    if (success && target > 0 && newTeams[currentTeamIdx].score >= target) {
        return { ...scored, phase: GamePhase.FINISHED, currentTurn: null };
    }

    // Teams left empty (everyone moved or kicked) are skipped; with nobody left the game ends
    const nextTeamIdx = nextTeamWithPlayers(newTeams, currentTeamIdx + 1);
    if (nextTeamIdx === -1) return { ...scored, phase: GamePhase.FINISHED, currentTurn: null };

    return { ...scored, ...turnForTeam(scored, nextTeamIdx, prev.currentTurn.roundNumber + 1) };
};

// --- Pure host-side game logic (kept out of the React hook so it can be tested) ---

export type JoinError = 'FULL' | 'LOCKED' | 'HOST_ID';
export const JOIN_ERROR_MESSAGES: Record<JoinError, string> = {
    FULL: 'Game is Full',
    LOCKED: 'Game is Locked',
    HOST_ID: 'This browser is hosting the game. Join from another browser or a private window.',
};
export const ALREADY_CONNECTED_MESSAGE = 'Player already connected';
export const ALREADY_EXISTS_MESSAGE = 'Player already exists';
export const REMOVED_MESSAGE = 'The moderator removed you from the game.';

// Whether a JOIN_ERROR should stop the player's automatic reconnects. "Already connected" clears
// by itself once the host notices the player's previous connection dropped, so keep retrying.
export const isFatalJoinError = (message: unknown): boolean => message !== ALREADY_CONNECTED_MESSAGE;

// Remove a player from the game. If they were acting, the turn passes to the next teammate
// (or to the next team if none is left) with a fresh timer, so the game can't get stuck.
export const applyKick = (prev: GameState, playerId: string): GameState => {
    const teams = prev.teams.map(t => {
        const idx = t.playerIds.indexOf(playerId);
        if (idx === -1) return t;
        // Removal shifts later players down one place; keep pointing at the same next player
        const nextPlayerIndex = idx < t.nextPlayerIndex ? t.nextPlayerIndex - 1 : t.nextPlayerIndex;
        return { ...t, playerIds: t.playerIds.filter(id => id !== playerId), nextPlayerIndex };
    });
    const state: GameState = { ...prev, players: prev.players.filter(p => p.id !== playerId), teams };

    const turn = prev.currentTurn;
    if (!turn || turn.actorId !== playerId) return state;

    // The kicked actor may have seen the clue, so take it out of the deck rather than reuse it
    const revealed = turn.clue;
    const clues = revealed
        ? state.clues.map(c => (c.id === revealed.id ? { ...c, status: 'skipped' as const } : c))
        : state.clues;

    const team = teams.find(t => t.id === turn.teamId);
    if (!team || team.playerIds.length === 0) {
        return calculateNextTurn({ ...state, clues, currentTurn: { ...turn, clue: null } }, false);
    }

    const idx = team.nextPlayerIndex < team.playerIds.length ? team.nextPlayerIndex : 0;
    return {
        ...state,
        clues,
        teams: teams.map(t => (t.id === team.id ? { ...t, nextPlayerIndex: (idx + 1) % t.playerIds.length } : t)),
        currentTurn: {
            ...turn,
            actorId: team.playerIds[idx],
            clue: null,
            timeLeft: clampRoundTime(prev.settings.roundTime),
            isActive: false,
        },
    };
};

// Add a new player (balancing teams) or refresh a returning one. Returning players keep
// their team and host flag. Always returns a new state object on success.
export const applyJoin = (
    prev: GameState,
    joining: Player,
    maxPlayers: number = MAX_PLAYERS,
): { state: GameState; error?: JoinError } => {
    const existingPlayer = prev.players.find(p => p.id === joining.id);

    // Nobody joins as the moderator, whose seat has no team and can never act
    if (existingPlayer?.isHost) return { state: prev, error: 'HOST_ID' };

    if (existingPlayer) {
        const updatedPlayer = { ...joining, teamId: existingPlayer.teamId, isHost: existingPlayer.isHost };
        return { state: { ...prev, players: prev.players.map(p => p.id === joining.id ? updatedPlayer : p) } };
    }

    if (prev.players.length >= maxPlayers) return { state: prev, error: 'FULL' };
    if (prev.settings.isLocked) return { state: prev, error: 'LOCKED' };

    const targetTeamId = [...prev.teams]
        .map(t => ({ id: t.id, count: t.playerIds.length }))
        .sort((a, b) => a.count - b.count)[0].id;

    const newPlayer = { ...joining, teamId: targetTeamId };
    return {
        state: {
            ...prev,
            players: [...prev.players, newPlayer],
            teams: prev.teams.map(t =>
                t.id === targetTeamId ? { ...t, playerIds: [...t.playerIds, newPlayer.id] } : t
            ),
        },
    };
};

// Result of comparing a presented join token with the one recorded for that player id.
export const checkJoinToken = (
    tokens: Record<string, string>,
    playerId: string,
    token: string,
): 'new' | 'match' | 'mismatch' => {
    const known = Object.prototype.hasOwnProperty.call(tokens, playerId) ? tokens[playerId] : undefined;
    if (!known) return 'new';
    return known === token ? 'match' : 'mismatch';
};

// One step of the current turn, with no check of who asked: the host and single-device views call
// this for their own buttons, and applyPlayerAction calls it once a remote actor is authorized.
// `random` is injectable so clue selection is deterministic in tests.
export const applyTurnAction = (
    prev: GameState,
    action: unknown,
    actionData?: any,
    random: () => number = Math.random,
): GameState => {
    if (prev.phase !== GamePhase.PLAYING || !prev.currentTurn) return prev;

    if (action === 'REVEAL_CLUE') {
        if (prev.currentTurn.clue) return prev;
        const pending = prev.clues.filter(c => c.status === 'pending');
        if (pending.length === 0) return { ...prev, phase: GamePhase.FINISHED };
        const nextClue = pending[Math.floor(random() * pending.length)];
        return { ...prev, currentTurn: { ...prev.currentTurn, clue: nextClue } };
    }

    if (action === 'START_TIMER') {
        if (prev.currentTurn.isActive) return prev;
        return { ...prev, currentTurn: { ...prev.currentTurn, isActive: true } };
    }

    if (action === 'MARK_RESULT') {
        // Must have revealed a clue, otherwise turns could be skipped for free
        if (!prev.currentTurn.clue) return prev;
        return calculateNextTurn(prev, actionData?.success === true);
    }

    return prev;
};

// One second of the round timer; running out ends the turn without a point
export const applyTimerTick = (prev: GameState): GameState => {
    if (!prev.currentTurn || !prev.currentTurn.isActive) return prev;
    const timeLeft = prev.currentTurn.timeLeft - 1;
    if (timeLeft <= 0) return calculateNextTurn(prev, false);
    return { ...prev, currentTurn: { ...prev.currentTurn, timeLeft } };
};

// Apply an action sent by a player. `playerId` must come from the connection, never the message.
export const applyPlayerAction = (
    prev: GameState,
    playerId: string,
    action: unknown,
    actionData?: any,
    random: () => number = Math.random,
): GameState => {
    if (prev.phase !== GamePhase.PLAYING) return prev;
    // Security: Ensure current turn actor matches requesting player
    if (!prev.currentTurn || prev.currentTurn.actorId !== playerId) return prev;
    // Only the host decides results unless it lets the actor do so
    if (action === 'MARK_RESULT' && !prev.settings.allowPlayerControl) return prev;
    return applyTurnAction(prev, action, actionData, random);
};

// Hook for the HOST
export const useHostGame = (roomCode: string) => {
    const [gameState, setGameState] = useState<GameState>(() => {
        const initial = createInitialState(roomCode, 'ONLINE');
        // A damaged save would otherwise fail on every reload, since the tab always returns here
        try {
            const savedStr = localStorage.getItem(`host_state_${roomCode}`);
            return hydrateState(savedStr ? JSON.parse(savedStr) : null, initial);
        } catch (err) {
            console.warn('Ignoring unreadable saved host state', err);
            return initial;
        }
    });

    const gameStateRef = useRef(gameState);
    const peerRef = useRef<Peer | null>(null);
    const connectionsRef = useRef<DataConnection[]>([]);
    // Connection -> player id it joined as. Actions are authorized against this,
    // never against a player id supplied in the message.
    const connPlayerRef = useRef<Map<DataConnection, string>>(new Map());
    // Player id -> join token, persisted so a host reload keeps the same protection.
    // Kept out of GameState because state is broadcast to every player.
    const tokensRef = useRef<Record<string, string>>((() => {
        try { return JSON.parse(localStorage.getItem(`host_tokens_${roomCode}`) || '{}'); } catch { return {}; }
    })());
    // Ids the host kicked, refused if they try to join again. Persisted like the tokens.
    const kickedRef = useRef<Set<string>>((() => {
        try {
            const saved = JSON.parse(localStorage.getItem(`host_kicked_${roomCode}`) || '[]');
            return new Set<string>(Array.isArray(saved) ? saved.filter((id: unknown) => typeof id === 'string') : []);
        } catch { return new Set<string>(); }
    })());

    // Player ids with an open connection, for showing who is away
    const [connectedIds, setConnectedIds] = useState<string[]>([]);
    const syncConnected = useCallback(() => {
        setConnectedIds(Array.from(new Set(connPlayerRef.current.values())));
    }, []);

    // When each connection last sent anything
    const lastSeenRef = useRef<Map<DataConnection, number>>(new Map());
    const forgetConnection = useCallback((conn: DataConnection) => {
        connectionsRef.current = connectionsRef.current.filter(c => c !== conn);
        connPlayerRef.current.delete(conn);
        lastSeenRef.current.delete(conn);
        syncConnected();
    }, [syncConnected]);

    // Drop connections that have gone quiet: the player shows as away, and they can join again
    // without being refused as "already connected"
    useEffect(() => {
        const interval = setInterval(() => {
            const now = Date.now();
            for (const [conn, seen] of lastSeenRef.current) {
                if (now - seen <= PLAYER_SILENCE_TIMEOUT_MS) continue;
                console.warn('Dropping silent connection:', conn.peer);
                forgetConnection(conn);
                conn.close();
            }
        }, HOST_LIVENESS_CHECK_MS);
        return () => clearInterval(interval);
    }, [forgetConnection]);

    // Keep ref sync
    useEffect(() => {
        gameStateRef.current = gameState;
    }, [gameState]);

    // Persist state for host refresh recovery. The timer changes state every second, so
    // writes are throttled (trailing edge) and flushed when the page is hidden or unloaded.
    const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closedRef = useRef(false);
    const flushPersist = useCallback(() => {
        if (persistTimerRef.current) {
            clearTimeout(persistTimerRef.current);
            persistTimerRef.current = null;
        }
        if (closedRef.current) return;
        try {
            localStorage.setItem(`host_state_${roomCode}`, JSON.stringify(gameStateRef.current));
        } catch (err) {
            console.warn('Failed to persist host state', err);
        }
    }, [roomCode]);

    useEffect(() => {
        if (!persistTimerRef.current) {
            persistTimerRef.current = setTimeout(flushPersist, PERSIST_INTERVAL_MS);
        }
    }, [gameState, flushPersist]);

    useEffect(() => {
        const onHide = () => { if (document.visibilityState === 'hidden') flushPersist(); };
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('pagehide', flushPersist);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('pagehide', flushPersist);
            flushPersist();
        };
    }, [flushPersist]);

    // Broadcast state changes
    useEffect(() => {
        connectionsRef.current.forEach(conn => {
            if (conn.open) {
                conn.send({
                    type: 'STATE_UPDATE',
                    payload: redactStateFor(gameState, connPlayerRef.current.get(conn)),
                });
            }
        });
    }, [gameState]);

    // Set when the room's id can't be claimed on the PeerJS broker, so players can't connect
    const [hostError, setHostError] = useState<string | null>(null);

    // Setup Host Peer
    useEffect(() => {
        const peerId = getPeerId(roomCode);
        let disposed = false;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let retries = 0;

        const handleConnection = (conn: DataConnection) => {
            console.log('New Player Connection:', conn.peer);

            conn.on('open', () => {
                if (!connectionsRef.current.includes(conn)) connectionsRef.current.push(conn);
                lastSeenRef.current.set(conn, Date.now());
            });

            conn.on('data', (data) => {
                // Anything counts as a sign of life, but only while the connection is still tracked
                if (lastSeenRef.current.has(conn)) lastSeenRef.current.set(conn, Date.now());
                const msg = data as NetworkMessage;
                if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
                if (msg.type === 'PING') return;

                if (msg.type === 'PLAYER_JOIN') {
                    const joining = sanitizeJoinPayload(msg.payload);
                    if (!joining) return;

                    // A connection speaks for one player only, so it can't fill the room with made-up ones
                    const bound = connPlayerRef.current.get(conn);
                    if (bound && bound !== joining.id) return;

                    if (kickedRef.current.has(joining.id)) {
                        conn.send({ type: 'JOIN_ERROR', payload: { message: REMOVED_MESSAGE } });
                        setTimeout(() => conn.close(), 500);
                        return;
                    }

                    const token = (msg.payload as any).token;
                    if (!isValidToken(token)) return;
                    const tokenStatus = checkJoinToken(tokensRef.current, joining.id, token);
                    if (tokenStatus === 'mismatch') {
                        conn.send({ type: 'JOIN_ERROR', payload: { message: ALREADY_EXISTS_MESSAGE } });
                        setTimeout(() => conn.close(), 500);
                        return;
                    }

                    // Refuse to take over a player that another live connection already holds
                    for (const [other, pid] of connPlayerRef.current) {
                        if (pid === joining.id && other !== conn && other.open) {
                            conn.send({ type: 'JOIN_ERROR', payload: { message: ALREADY_CONNECTED_MESSAGE } });
                            setTimeout(() => conn.close(), 500);
                            return;
                        }
                    }

                    // Decide against the latest known state. The updater below stays pure and the
                    // joiner receives its state via the broadcast effect once the update lands.
                    const { error } = applyJoin(gameStateRef.current, joining);
                    if (error) {
                        conn.send({ type: 'JOIN_ERROR', payload: { message: JOIN_ERROR_MESSAGES[error] } });
                        setTimeout(() => conn.close(), 500);
                        return;
                    }

                    connPlayerRef.current.set(conn, joining.id);
                    syncConnected();
                    if (tokenStatus === 'new') {
                        tokensRef.current[joining.id] = token;
                        try { localStorage.setItem(`host_tokens_${roomCode}`, JSON.stringify(tokensRef.current)); } catch {}
                    }
                    setGameState(prev => applyJoin(prev, joining).state);
                }

                if (msg.type === 'REQUEST_STATE') {
                    conn.send({
                        type: 'STATE_UPDATE',
                        payload: redactStateFor(gameStateRef.current, connPlayerRef.current.get(conn)),
                    });
                }

                if (msg.type === 'PLAYER_ACTION') {
                    // Identity comes from the connection, not the message
                    const playerId = connPlayerRef.current.get(conn);
                    if (!playerId || !msg.payload || typeof msg.payload !== 'object') return;
                    const { action, data: actionData } = msg.payload;

                    setGameState(prev => applyPlayerAction(prev, playerId, action, actionData));
                }
            });

            conn.on('close', () => forgetConnection(conn));

            conn.on('error', (err) => {
                console.error('Connection error:', err);
                forgetConnection(conn);
            });
        };

        const start = () => {
            console.log('Initializing Host Peer:', peerId);
            const peer = new Peer(peerId, { debug: 1 });
            peerRef.current = peer;
            // Set before we destroy this peer ourselves, so its 'disconnected' event isn't taken for a dropout
            let abandoned = false;

            peer.on('open', (id) => {
                console.log('Host Online:', id);
                retries = 0;
                setHostError(null);
            });

            peer.on('connection', handleConnection);

            // Losing the broker leaves open player connections working, but nobody new can reach the room
            peer.on('disconnected', () => {
                if (disposed || abandoned || peer.destroyed) return;
                setHostError(HOST_RECONNECTING_MESSAGE);
                if (reconnectTimer) clearTimeout(reconnectTimer);
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    if (!disposed && !abandoned && !peer.destroyed && peer.disconnected) peer.reconnect();
                }, HOST_ID_RETRY_MS);
            });

            peer.on('error', (err) => {
                console.error('Host Peer Error:', err);
                // A reload (or React StrictMode's remount) can find the broker still holding this
                // id for the previous page. It is released shortly, so claim it again.
                if (disposed) return;
                if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
                    setHostError(HOST_RECONNECTING_MESSAGE);
                    return;
                }
                if (err.type !== 'unavailable-id') return;
                abandoned = true;
                peer.destroy();
                if (retries >= MAX_HOST_ID_RETRIES) {
                    setHostError('Players can\'t connect: this room is already open in another window or tab.');
                    return;
                }
                retries++;
                retryTimer = setTimeout(start, HOST_ID_RETRY_MS);
            });
        };

        start();

        return () => {
            disposed = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (reconnectTimer) clearTimeout(reconnectTimer);
            peerRef.current?.destroy();
        };
    }, [roomCode, forgetConnection]);

    // Remove a player for good: they leave the game, their connection is closed and they can't rejoin
    const kickPlayer = useCallback((playerId: string) => {
        setGameState(prev => applyKick(prev, playerId));
        kickedRef.current.add(playerId);
        try { localStorage.setItem(`host_kicked_${roomCode}`, JSON.stringify([...kickedRef.current])); } catch {}
        for (const [conn, pid] of connPlayerRef.current) {
            if (pid !== playerId) continue;
            connPlayerRef.current.delete(conn);
            // No more state for them; the message below is the last thing they get
            connectionsRef.current = connectionsRef.current.filter(c => c !== conn);
            if (conn.open) conn.send({ type: 'JOIN_ERROR', payload: { message: REMOVED_MESSAGE } });
            setTimeout(() => conn.close(), 500);
        }
        syncConnected();
    }, [roomCode, syncConnected]);

    // Host Action to close game
    const closeGame = useCallback(() => {
        connectionsRef.current.forEach(conn => {
            if (conn.open) conn.send({ type: 'GAME_ENDED', payload: {} });
        });
        if (peerRef.current) {
            setTimeout(() => peerRef.current?.destroy(), 500);
        }
        // Stop any pending or unmount-time write from resurrecting the cleared state
        closedRef.current = true;
        if (persistTimerRef.current) {
            clearTimeout(persistTimerRef.current);
            persistTimerRef.current = null;
        }
        localStorage.removeItem(`host_state_${roomCode}`);
        localStorage.removeItem(`host_tokens_${roomCode}`);
        localStorage.removeItem(`host_kicked_${roomCode}`);
    }, [roomCode]);

    const updateState = useCallback((updater: (prev: GameState) => GameState) => {
        setGameState(prev => updater(prev));
    }, []);

    return { gameState, updateState, closeGame, kickPlayer, connectedIds, hostError };
};

// Hook for the PLAYER
export const usePlayerGame = (roomCode: string, currentPlayer: Player) => {
    const [gameState, setGameState] = useState<GameState | null>(null);
    const gameStateRef = useRef<GameState | null>(null); // Use ref to track state inside effects without dependency
    const [error, setError] = useState<string | null>(null);
    const [isConnected, setIsConnected] = useState(false);
    const [retryTrigger, setRetryTrigger] = useState(0); // Trigger to force re-setup

    const peerRef = useRef<Peer | null>(null);
    const connRef = useRef<DataConnection | null>(null);
    // Set when the host refused us for good or ended the game. A ref, not the `error` state,
    // because the reconnect handlers below are created once per connection attempt and would
    // otherwise keep seeing the value `error` had at that time.
    const stoppedRef = useRef(false);
    // When the attempt in connRef started, while it is not open yet
    const connStartedRef = useRef(0);
    // Heartbeats in a row that found no open connection
    const failedAttemptsRef = useRef(0);

    // Sync ref
    useEffect(() => {
        gameStateRef.current = gameState;
    }, [gameState]);

    // Manual reconnect function
    const reconnect = useCallback(() => {
        console.log('Manual reconnect triggered');
        setError(null);
        setRetryTrigger(prev => prev + 1);
    }, []);

    useEffect(() => {
        // Cleanup old peer if exists
        if (peerRef.current) {
            peerRef.current.destroy();
        }

        const peer = new Peer();
        peerRef.current = peer;
        // A manual reconnect starts over, even after a fatal error
        stoppedRef.current = false;
        failedAttemptsRef.current = 0;
        connRef.current = null;

        // Forget `conn` only if it is still the current attempt; an old one closing must not drop the live one
        const forget = (conn: DataConnection) => {
            if (connRef.current !== conn) return;
            connRef.current = null;
            setIsConnected(false);
        };

        const connectToHost = () => {
            if (stoppedRef.current) return;
            const current = connRef.current;
            if (current?.open) return;
            // One attempt at a time: a slow one gets time to open before it is replaced
            if (current && Date.now() - connStartedRef.current < PENDING_CONNECTION_TIMEOUT_MS) return;
            if (current) {
                connRef.current = null;
                current.close();
            }

            console.log('Connecting to host...');
            const hostId = getPeerId(roomCode);
            const conn = peer.connect(hostId, { reliable: true });
            connRef.current = conn;
            connStartedRef.current = Date.now();

            conn.on('open', () => {
                console.log('Connected to Host');
                failedAttemptsRef.current = 0;
                setError(null);
                setIsConnected(true);
                conn.send({ type: 'PLAYER_JOIN', payload: { ...currentPlayer, token: getPlayerToken(currentPlayer.id) } });
                conn.send({ type: 'REQUEST_STATE', payload: { playerId: currentPlayer.id } });
            });

            conn.on('data', (data) => {
                const msg = data as NetworkMessage;
                if (msg.type === 'STATE_UPDATE') {
                    setGameState(msg.payload);
                    setError(null);
                    setIsConnected(true);
                }
                if (msg.type === 'JOIN_ERROR') {
                    if (isFatalJoinError(msg.payload?.message)) stoppedRef.current = true;
                    setError(msg.payload.message);
                    conn.close();
                }
                if (msg.type === 'GAME_ENDED') {
                    stoppedRef.current = true;
                    setGameState(prev => prev ? { ...prev, phase: GamePhase.FINISHED } : null);
                    setError("Host ended the game.");
                    conn.close();
                }
            });

            conn.on('close', () => {
                console.warn('Connection closed');
                forget(conn);
            });

            conn.on('error', (err) => {
                console.error('Connection error', err);
                forget(conn);
            });
        };

        peer.on('open', () => {
            connectToHost();
        });

        peer.on('error', (err) => {
            console.error('Player Peer Error', err);
            // Don't set error immediately for disconnects, only fatal
            if (err.type === 'peer-unavailable') {
                // Host might be temporarily offline (reloading), so we don't set a hard error.
                // The pending attempt has failed, so the loop may retry right away.
                setIsConnected(false);
                if (connRef.current && !connRef.current.open) connRef.current = null;
            } else {
                // For other errors, just mark disconnected, let heartbeat retry
                setIsConnected(false);
            }
        });

        // Auto-reconnect logic handles both visibility (tab switching) and focus (window activation)
        const handleReconnection = () => {
            if (stoppedRef.current) return;
            if (document.visibilityState === 'visible') {
                console.log('App gained focus/visibility. Checking connection...');

                if (peer.disconnected && !peer.destroyed) {
                    console.log('Peer disconnected, attempting reconnect...');
                    peer.reconnect();
                }
                if (!connRef.current || !connRef.current.open) {
                    console.log('Connection closed, attempting connectToHost...');
                    connectToHost();
                }
            }
        };

        document.addEventListener('visibilitychange', handleReconnection);
        window.addEventListener('focus', handleReconnection);

        const interval = setInterval(() => {
            if (peer.destroyed || stoppedRef.current) return;

            if (peer.disconnected && !peer.destroyed) {
                console.log('Heartbeat: Peer disconnected, reconnecting...');
                peer.reconnect();
            }

            if (!connRef.current || !connRef.current.open) {
                failedAttemptsRef.current++;
                if (failedAttemptsRef.current >= PLAYER_MAX_FAILED_ATTEMPTS) {
                    // The host is gone (closed its tab without ending the game); stop until asked to try again
                    stoppedRef.current = true;
                    setError(HOST_UNREACHABLE_MESSAGE);
                    return;
                }
                console.log('Heartbeat: Connection lost, retrying host...');
                if (peer.open) connectToHost();
            } else {
                // Lets the host tell a live player from one whose page went away
                connRef.current.send({ type: 'PING' });
                // Heartbeat: Use ref to avoid dependency cycle
                if (!gameStateRef.current) {
                    connRef.current.send({ type: 'REQUEST_STATE', payload: { playerId: currentPlayer.id } });
                }
            }
        }, PLAYER_HEARTBEAT_MS);

        return () => {
            document.removeEventListener('visibilitychange', handleReconnection);
            window.removeEventListener('focus', handleReconnection);
            clearInterval(interval);
            peer.destroy();
        };
    }, [roomCode, currentPlayer.id, retryTrigger]); // Depend on retryTrigger to force restart

    const sendAction = useCallback((action: PlayerActionType, data?: any) => {
        if (connRef.current?.open) {
            connRef.current.send({
                type: 'PLAYER_ACTION',
                payload: { action, playerId: currentPlayer.id, data }
            });
        } else {
            console.warn("Action failed: Connection not open");
        }
    }, [currentPlayer.id]);

    return { gameState, sendAction, error, isConnected, reconnect };
};
