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
  JOIN_ERROR_MESSAGES,
  MAX_HOST_ID_RETRIES,
  PLAYER_HEARTBEAT_MS,
  useHostGame,
  usePlayerGame,
} from './network';
import { Player } from '../types';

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

  it('cancels a pending retry on unmount', () => {
    const hook = renderHook(() => useHostGame('ROOM1234'));
    act(() => fake.peers[0].emit('error', unavailable()));
    hook.unmount();
    tick(HOST_ID_RETRY_MS * 3);
    expect(fake.peers).toHaveLength(1);
  });
});
