// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for PeerJS that records every peer and connection so tests can drive the events.
const fake = vi.hoisted(() => {
  type Handler = (...args: any[]) => void;
  class Emitter {
    handlers = new Map<string, Handler[]>();
    on(event: string, fn: Handler) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
      return this;
    }
    emit(event: string, ...args: any[]) {
      (this.handlers.get(event) ?? []).forEach(fn => fn(...args));
    }
  }
  class FakeConn extends Emitter {
    open = false;
    sent: any[] = [];
    send(msg: any) { this.sent.push(msg); }
    close() {
      if (!this.open) return;
      this.open = false;
      this.emit('close');
    }
  }
  const peers: FakePeer[] = [];
  class FakePeer extends Emitter {
    open = false;
    destroyed = false;
    disconnected = false;
    conns: FakeConn[] = [];
    constructor(readonly id?: string) {
      super();
      peers.push(this);
    }
    connect() {
      const conn = new FakeConn();
      this.conns.push(conn);
      return conn;
    }
    reconnect() {}
    destroy() { this.destroyed = true; }
  }
  return { peers, FakePeer, FakeConn };
});

vi.mock('peerjs', () => ({ Peer: fake.FakePeer }));

import {
  ALREADY_CONNECTED_MESSAGE,
  HOST_ID_RETRY_MS,
  HOST_LIVENESS_CHECK_MS,
  HOST_RECONNECTING_MESSAGE,
  HOST_UNREACHABLE_MESSAGE,
  JOIN_ERROR_MESSAGES,
  MAX_HOST_ID_RETRIES,
  PENDING_CONNECTION_TIMEOUT_MS,
  PLAYER_HEARTBEAT_MS,
  PLAYER_MAX_FAILED_ATTEMPTS,
  PLAYER_SILENCE_TIMEOUT_MS,
  REMOVED_MESSAGE,
  useHostGame,
  usePlayerGame,
} from './network';
import { GamePhase, Player } from '../types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const renderHook = <T,>(hook: () => T) => {
  const result = { current: undefined as T };
  const root = createRoot(document.createElement('div'));
  const Probe = () => {
    result.current = hook();
    return null;
  };
  act(() => root.render(createElement(Probe)));
  return { result, unmount: () => act(() => root.unmount()) };
};

const player: Player = { id: 'p1', name: 'P1', avatarSeed: 's', avatarStyle: 'bottts', isHost: false };

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fake.peers.length = 0;
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('usePlayerGame reconnects', () => {
  // Render the hook and get it connected to the host
  const connect = () => {
    const hook = renderHook(() => usePlayerGame('ROOM1234', player));
    const peer = fake.peers[fake.peers.length - 1];
    act(() => {
      peer.open = true;
      peer.emit('open');
    });
    const conn = peer.conns[0];
    act(() => {
      conn.open = true;
      conn.emit('open');
    });
    return { hook, peer, conn };
  };

  const receive = (conn: InstanceType<typeof fake.FakeConn>, msg: unknown) =>
    act(() => conn.emit('data', msg));

  it('retries after an ordinary dropped connection', () => {
    const { hook, peer, conn } = connect();
    act(() => conn.close());
    tick(PLAYER_HEARTBEAT_MS);
    expect(peer.conns).toHaveLength(2);
    hook.unmount();
  });

  it('stops retrying after the host refuses the join because the game is locked', () => {
    const { hook, peer, conn } = connect();
    receive(conn, { type: 'JOIN_ERROR', payload: { message: JOIN_ERROR_MESSAGES.LOCKED } });
    expect(hook.result.current.error).toBe(JOIN_ERROR_MESSAGES.LOCKED);

    tick(PLAYER_HEARTBEAT_MS * 10);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(peer.conns).toHaveLength(1);
    hook.unmount();
  });

  it('stops retrying after the host ends the game', () => {
    const { hook, peer, conn } = connect();
    receive(conn, { type: 'GAME_ENDED', payload: {} });
    tick(PLAYER_HEARTBEAT_MS * 10);
    expect(peer.conns).toHaveLength(1);
    expect(hook.result.current.error).toBe('Host ended the game.');
    hook.unmount();
  });

  it('keeps retrying while its previous connection is still held by the host', () => {
    const { hook, peer, conn } = connect();
    receive(conn, { type: 'JOIN_ERROR', payload: { message: ALREADY_CONNECTED_MESSAGE } });
    tick(PLAYER_HEARTBEAT_MS);
    expect(peer.conns).toHaveLength(2);
    hook.unmount();
  });

  it('pings the host on every heartbeat while connected', () => {
    const { hook, conn } = connect();
    tick(PLAYER_HEARTBEAT_MS * 3);
    expect(conn.sent.filter(m => m.type === 'PING')).toHaveLength(3);
    hook.unmount();
  });

  it('gives up and reports the host unreachable after repeated failed attempts', () => {
    const { hook, peer, conn } = connect();
    act(() => conn.close());
    tick(PLAYER_HEARTBEAT_MS * (PLAYER_MAX_FAILED_ATTEMPTS - 1));
    expect(hook.result.current.error).toBeNull();
    tick(PLAYER_HEARTBEAT_MS);
    expect(hook.result.current.error).toBe(HOST_UNREACHABLE_MESSAGE);
    const attempts = peer.conns.length;
    tick(PLAYER_HEARTBEAT_MS * 5);
    expect(peer.conns).toHaveLength(attempts);
    hook.unmount();
  });

  it('waits for a slow connection attempt instead of stacking up new ones', () => {
    const hook = renderHook(() => usePlayerGame('ROOM1234', player));
    const peer = fake.peers[fake.peers.length - 1];
    act(() => {
      peer.open = true;
      peer.emit('open');
    });
    expect(peer.conns).toHaveLength(1);
    tick(PENDING_CONNECTION_TIMEOUT_MS - PLAYER_HEARTBEAT_MS);
    expect(peer.conns).toHaveLength(1);
    tick(PLAYER_HEARTBEAT_MS * 2);
    expect(peer.conns).toHaveLength(2);
    hook.unmount();
  });

  it("ignores an abandoned attempt closing after a newer one opened", () => {
    const hook = renderHook(() => usePlayerGame('ROOM1234', player));
    const peer = fake.peers[fake.peers.length - 1];
    act(() => {
      peer.open = true;
      peer.emit('open');
    });
    tick(PENDING_CONNECTION_TIMEOUT_MS + PLAYER_HEARTBEAT_MS);
    const [stale, live] = peer.conns;
    act(() => {
      live.open = true;
      live.emit('open');
    });
    expect(hook.result.current.isConnected).toBe(true);

    act(() => stale.emit('close'));
    expect(hook.result.current.isConnected).toBe(true);
    tick(PLAYER_HEARTBEAT_MS * 3);
    expect(peer.conns).toHaveLength(2);
    hook.unmount();
  });

  it('starts over when the player asks to try again', () => {
    const { hook, conn } = connect();
    receive(conn, { type: 'JOIN_ERROR', payload: { message: JOIN_ERROR_MESSAGES.LOCKED } });

    act(() => hook.result.current.reconnect());
    expect(hook.result.current.error).toBeNull();
    const retryPeer = fake.peers[fake.peers.length - 1];
    act(() => {
      retryPeer.open = true;
      retryPeer.emit('open');
    });
    expect(retryPeer.conns).toHaveLength(1);
    // And the background loop is running again
    act(() => retryPeer.conns[0].emit('close'));
    tick(PLAYER_HEARTBEAT_MS);
    expect(retryPeer.conns).toHaveLength(2);
    hook.unmount();
  });
});

describe('useHostGame players', () => {
  const TOKEN = 'token-0123456789';

  // A player connection arriving at the host's peer
  const incoming = (hostPeer: InstanceType<typeof fake.FakePeer>) => {
    const conn = new fake.FakeConn();
    act(() => {
      hostPeer.emit('connection', conn);
      conn.open = true;
      conn.emit('open');
    });
    return conn;
  };
  const join = (conn: InstanceType<typeof fake.FakeConn>, id: string, token = TOKEN) =>
    act(() => conn.emit('data', { type: 'PLAYER_JOIN', payload: { ...player, id, name: id, token } }));
  const ids = (hook: { result: { current: ReturnType<typeof useHostGame> } }) =>
    hook.result.current.gameState.players.map(p => p.id);
  const lastMessage = (conn: InstanceType<typeof fake.FakeConn>) => conn.sent[conn.sent.length - 1];

  it('lets one connection join as one player only', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const conn = incoming(fake.peers[0]);
    join(conn, 'p1');
    join(conn, 'p2');
    join(conn, 'p3');
    expect(ids(hook)).toEqual(['p1']);
    expect(hook.result.current.connectedIds).toEqual(['p1']);
    hook.unmount();
  });

  it('removes a kicked player, closes their connection and refuses them afterwards', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const conn = incoming(fake.peers[0]);
    join(conn, 'p1');
    expect(ids(hook)).toEqual(['p1']);

    act(() => hook.result.current.kickPlayer('p1'));
    expect(ids(hook)).toEqual([]);
    expect(hook.result.current.connectedIds).toEqual([]);
    expect(lastMessage(conn)).toEqual({ type: 'JOIN_ERROR', payload: { message: REMOVED_MESSAGE } });
    tick(500);
    expect(conn.open).toBe(false);

    const again = incoming(fake.peers[0]);
    join(again, 'p1');
    expect(lastMessage(again)).toEqual({ type: 'JOIN_ERROR', payload: { message: REMOVED_MESSAGE } });
    expect(ids(hook)).toEqual([]);
    hook.unmount();
  });

  it('remembers kicked players after the host reloads, until the game is closed', () => {
    const first = renderHook(() => useHostGame('ROOM1234'));
    join(incoming(fake.peers[0]), 'p1');
    act(() => first.result.current.kickPlayer('p1'));
    first.unmount();

    const reloaded = renderHook(() => useHostGame('ROOM1234'));
    const conn = incoming(fake.peers[fake.peers.length - 1]);
    join(conn, 'p1');
    expect(lastMessage(conn)).toEqual({ type: 'JOIN_ERROR', payload: { message: REMOVED_MESSAGE } });

    act(() => reloaded.result.current.closeGame());
    expect(localStorage.getItem('host_kicked_ROOM1234')).toBeNull();
    reloaded.unmount();
  });

  it('drops a connection that goes silent, so the player shows as away and can rejoin', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const conn = incoming(fake.peers[0]);
    join(conn, 'p1');
    expect(hook.result.current.connectedIds).toEqual(['p1']);

    tick(PLAYER_SILENCE_TIMEOUT_MS + HOST_LIVENESS_CHECK_MS);
    expect(hook.result.current.connectedIds).toEqual([]);
    expect(conn.open).toBe(false);
    expect(ids(hook)).toEqual(['p1']);

    // Back from a new connection with the same token: not refused as "already connected"
    const again = incoming(fake.peers[0]);
    join(again, 'p1');
    expect(again.sent.some(m => m.type === 'JOIN_ERROR')).toBe(false);
    expect(hook.result.current.connectedIds).toEqual(['p1']);
    hook.unmount();
  });

  it('keeps a connection that keeps pinging', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const conn = incoming(fake.peers[0]);
    join(conn, 'p1');
    for (let i = 0; i < 10; i++) {
      tick(PLAYER_HEARTBEAT_MS);
      act(() => conn.emit('data', { type: 'PING' }));
    }
    expect(conn.open).toBe(true);
    expect(hook.result.current.connectedIds).toEqual(['p1']);
    hook.unmount();
  });

  it('marks a player as away when their connection closes', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const conn = incoming(fake.peers[0]);
    join(conn, 'p1');
    act(() => conn.close());
    expect(hook.result.current.connectedIds).toEqual([]);
    expect(ids(hook)).toEqual(['p1']);
    hook.unmount();
  });
});

describe('useHostGame peer id', () => {
  const unavailable = () => Object.assign(new Error('ID is taken'), { type: 'unavailable-id' });

  it('claims the room id again when the broker still holds it after a reload', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const first = fake.peers[0];
    expect(first.id).toBe('charades-genai-party-2025-ROOM1234');

    act(() => first.emit('error', unavailable()));
    expect(first.destroyed).toBe(true);
    expect(fake.peers).toHaveLength(1);

    tick(HOST_ID_RETRY_MS);
    expect(fake.peers).toHaveLength(2);
    expect(fake.peers[1].id).toBe(first.id);
    expect(hook.result.current.hostError).toBeNull();
    hook.unmount();
  });

  it('reports an error once the id stays taken', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    for (let i = 0; i <= MAX_HOST_ID_RETRIES; i++) {
      act(() => fake.peers[fake.peers.length - 1].emit('error', unavailable()));
      tick(HOST_ID_RETRY_MS);
    }
    expect(fake.peers).toHaveLength(MAX_HOST_ID_RETRIES + 1);
    expect(hook.result.current.hostError).toMatch(/already open in another window/);
    hook.unmount();
  });

  it('does not retry for other peer errors', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    act(() => fake.peers[0].emit('error', Object.assign(new Error('net'), { type: 'network' })));
    tick(HOST_ID_RETRY_MS * 3);
    expect(fake.peers).toHaveLength(1);
    hook.unmount();
  });

  it('reconnects to the broker after losing it and shows a banner meanwhile', () => {
    const reconnect = vi.spyOn(fake.FakePeer.prototype, 'reconnect');
    const hook = renderHook(() => useHostGame('ROOM1234'));
    const peer = fake.peers[0];
    act(() => peer.emit('open', peer.id));

    act(() => {
      peer.disconnected = true;
      peer.emit('disconnected');
    });
    expect(hook.result.current.hostError).toBe(HOST_RECONNECTING_MESSAGE);
    expect(reconnect).not.toHaveBeenCalled();

    tick(HOST_ID_RETRY_MS);
    expect(reconnect).toHaveBeenCalledTimes(1);

    act(() => {
      peer.disconnected = false;
      peer.emit('open', peer.id);
    });
    expect(hook.result.current.hostError).toBeNull();
    hook.unmount();
  });

  it('starts a fresh game when the saved state is unreadable', () => {
    localStorage.setItem('host_state_ROOM1234', '{not json');
    const hook = renderHook(() => useHostGame('ROOM1234'));
    expect(hook.result.current.gameState.phase).toBe(GamePhase.LOBBY);
    expect(hook.result.current.gameState.teams).toHaveLength(2);
    hook.unmount();
  });

  it('ignores a saved state with the wrong shape', () => {
    localStorage.setItem('host_state_ROOM1234', JSON.stringify({ phase: 'PLAYING' }));
    const hook = renderHook(() => useHostGame('ROOM1234'));
    expect(hook.result.current.gameState.phase).toBe(GamePhase.LOBBY);
    hook.unmount();
  });

  it('cancels a pending retry on unmount', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    act(() => fake.peers[0].emit('error', unavailable()));
    hook.unmount();
    tick(HOST_ID_RETRY_MS * 3);
    expect(fake.peers).toHaveLength(1);
  });
});
