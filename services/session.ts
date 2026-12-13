import { Player } from '../types';
import { AVATAR_STYLES, ROOM_CODE_LENGTH } from '../constants';

// The room this tab is hosting, so a reload goes back to the same game instead of the landing
// page. sessionStorage is per tab: other tabs opened to join as a player don't become hosts.
const KEY = 'charades_host_session';
const ROOM_CODE_PATTERN = new RegExp(`^[A-Z0-9]{${ROOM_CODE_LENGTH}}$`);

export interface HostSession {
  roomCode: string;
  player: Player;
}

export const saveHostSession = (session: HostSession): void => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // Storage unavailable (private mode, quota): a reload just returns to the menu
  }
};

export const clearHostSession = (): void => {
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
};

export const loadHostSession = (): HostSession | null => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    const p = saved?.player;
    if (typeof saved?.roomCode !== 'string' || !ROOM_CODE_PATTERN.test(saved.roomCode)) return null;
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || typeof p.avatarSeed !== 'string') {
      return null;
    }
    return {
      roomCode: saved.roomCode,
      player: {
        id: p.id,
        name: p.name,
        avatarSeed: p.avatarSeed,
        avatarStyle: AVATAR_STYLES.includes(p.avatarStyle) ? p.avatarStyle : AVATAR_STYLES[0],
        isHost: true,
      },
    };
  } catch {
    return null;
  }
};
