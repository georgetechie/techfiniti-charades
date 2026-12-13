// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Replace the views with markers so these tests cover only App's choice of screen
vi.mock('./views/Landing', () => ({
  LandingView: ({ onHost }: any) => (
    <button
      id="host"
      onClick={() => onHost('ABCD2345', { id: 'h1', name: 'Host', avatarSeed: 's', avatarStyle: 'bottts', isHost: true })}
    >
      landing
    </button>
  ),
}));
vi.mock('./views/HostView', () => ({
  HostView: ({ roomCode, hostPlayer, onExit }: any) => (
    <button id="exit" onClick={onExit}>{`host:${roomCode}:${hostPlayer.id}`}</button>
  ),
}));
vi.mock('./views/PlayerView', () => ({ PlayerView: () => <div>player</div> }));
vi.mock('./views/SingleDeviceView', () => ({ SingleDeviceView: () => <div>single</div> }));

import App from './App';
import { loadHostSession, saveHostSession } from './services/session';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const render = () => {
  container = document.createElement('div');
  root = createRoot(container);
  act(() => root.render(<App />));
};
const click = (id: string) => act(() => (container.querySelector(`#${id}`) as HTMLElement).click());

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('App host session', () => {
  it('shows the landing page when this tab is not hosting', () => {
    render();
    expect(container.textContent).toContain('landing');
  });

  it('returns a reloaded host to the same room', () => {
    saveHostSession({
      roomCode: 'ABCD2345',
      player: { id: 'h1', name: 'Host', avatarSeed: 's', avatarStyle: 'bottts', isHost: true },
    });
    render();
    expect(container.textContent).toContain('host:ABCD2345:h1');
  });

  it('remembers a new room when hosting starts, and forgets it on exit', () => {
    // handleLeave navigates to clear the URL; keep jsdom from attempting it
    vi.stubGlobal('location', { ...window.location, href: '', pathname: '/' });
    render();
    click('host');
    expect(loadHostSession()?.roomCode).toBe('ABCD2345');

    click('exit');
    expect(loadHostSession()).toBeNull();
  });
});
