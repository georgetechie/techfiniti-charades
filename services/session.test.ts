// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { clearHostSession, loadHostSession, saveHostSession } from './session';
import { AVATAR_STYLES } from '../constants';
import { Player } from '../types';

const host: Player = { id: 'h1', name: 'Host', avatarSeed: 'seed', avatarStyle: AVATAR_STYLES[2], isHost: true };

beforeEach(() => sessionStorage.clear());

describe('host session', () => {
  it('round-trips the room code and host player', () => {
    saveHostSession({ roomCode: 'ABCD2345', player: host });
    expect(loadHostSession()).toEqual({ roomCode: 'ABCD2345', player: host });
  });

  it('is empty until saved and after clearing', () => {
    expect(loadHostSession()).toBeNull();
    saveHostSession({ roomCode: 'ABCD2345', player: host });
    clearHostSession();
    expect(loadHostSession()).toBeNull();
  });

  it('ignores corrupt or malformed data', () => {
    const save = (v: string) => sessionStorage.setItem('charades_host_session', v);
    for (const bad of [
      '{not json',
      'null',
      JSON.stringify({ roomCode: 'short', player: host }),
      JSON.stringify({ roomCode: 'abcd2345', player: host }),
      JSON.stringify({ roomCode: 'ABCD2345' }),
      JSON.stringify({ roomCode: 'ABCD2345', player: { ...host, id: '' } }),
      JSON.stringify({ roomCode: 'ABCD2345', player: { ...host, name: 5 } }),
    ]) {
      save(bad);
      expect(loadHostSession()).toBeNull();
    }
  });

  it('always restores the player as host and repairs an unknown avatar style', () => {
    sessionStorage.setItem(
      'charades_host_session',
      JSON.stringify({ roomCode: 'ABCD2345', player: { ...host, isHost: false, avatarStyle: 'nope', extra: 1 } }),
    );
    expect(loadHostSession()?.player).toEqual({ ...host, avatarStyle: AVATAR_STYLES[0] });
  });
});
