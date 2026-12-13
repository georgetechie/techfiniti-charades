import React, { useCallback, useState, useRef } from 'react';
import { Player, GamePhase } from './types';
import { LandingView } from './views/Landing';
import { HostView } from './views/HostView';
import { PlayerView } from './views/PlayerView';
import { SingleDeviceView } from './views/SingleDeviceView';
import { clearHostSession, loadHostSession, saveHostSession } from './services/session';

export default function App() {
  // A host that reloads goes straight back to its room; its game state is restored by useHostGame
  const [restored] = useState(loadHostSession);
  const [role, setRole] = useState<'NONE' | 'HOST' | 'PLAYER' | 'SINGLE'>(restored ? 'HOST' : 'NONE');
  const [roomCode, setRoomCode] = useState<string>(restored?.roomCode ?? '');
  const [playerInfo, setPlayerInfo] = useState<Player | null>(restored?.player ?? null);
  
  // Initialize from URL immediately to ensure child components get the prop on first render
  const [initialJoinCode] = useState<string>(() => {
    if (typeof window !== 'undefined') {
       const params = new URLSearchParams(window.location.search);
       return params.get('code') || '';
    }
    return '';
  });

  const handleHostCreate = (code: string, hostPlayer: Player) => {
    saveHostSession({ roomCode: code, player: hostPlayer });
    setRoomCode(code);
    setPlayerInfo(hostPlayer);
    setRole('HOST');
  };

  const handlePlayerJoin = (code: string, player: Player) => {
    setRoomCode(code);
    setPlayerInfo(player);
    setRole('PLAYER');
  };

  const handleSingleDevice = () => {
      setRole('SINGLE');
  };

  // Set by HostView: ends the game for the players before leaving
  const hostExitRef = useRef<(() => void) | null>(null);
  const registerHostExit = useCallback((leave: (() => void) | null) => { hostExitRef.current = leave; }, []);

  const handleLeave = () => {
    clearHostSession();
    setRole('NONE');
    setRoomCode('');
    setPlayerInfo(null);
    window.location.href = window.location.pathname; // Clear params on exit
  };

  return (
    <div className="min-h-screen bg-dark-900 text-white flex flex-col">
      <header className="p-4 border-b border-white/5 flex justify-between items-center bg-dark-800/50 backdrop-blur-md sticky top-0 z-50">
        <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-brand-500 rounded-lg flex items-center justify-center font-bold text-xl">C</div>
            <h1 className="font-bold text-lg tracking-tight">Charades AI</h1>
        </div>
        {role !== 'NONE' && (
             <div className="flex items-center gap-4">
                 {role !== 'SINGLE' && <span className="hidden sm:inline-block text-sm text-white/50">Room: <strong className="text-white">{roomCode}</strong></span>}
                 <button onClick={() => (role === 'HOST' && hostExitRef.current ? hostExitRef.current() : handleLeave())} className="text-xs bg-white/10 hover:bg-white/20 px-3 py-1 rounded-full transition-colors">
                    Exit
                 </button>
             </div>
        )}
      </header>

      <main className="flex-1 flex flex-col p-4 md:p-6 max-w-5xl mx-auto w-full">
        {role === 'NONE' && (
          <LandingView 
            onHost={handleHostCreate} 
            onJoin={handlePlayerJoin} 
            onSingleDevice={handleSingleDevice}
            initialCode={initialJoinCode}
          />
        )}
        {role === 'HOST' && playerInfo && (
          <HostView roomCode={roomCode} hostPlayer={playerInfo} onExit={handleLeave} registerExit={registerHostExit} />
        )}
        {role === 'PLAYER' && playerInfo && (
          <PlayerView roomCode={roomCode} player={playerInfo} />
        )}
        {role === 'SINGLE' && (
            <SingleDeviceView onExit={handleLeave} />
        )}
      </main>
      
      {/* Disclaimer for demo environment */}
      {role !== 'NONE' && role !== 'SINGLE' && (
        <div className="fixed bottom-2 right-2 text-[10px] text-white/20 max-w-[200px] text-right pointer-events-none">
            Demo Mode: Open this URL in another tab to join as a player.
        </div>
      )}
    </div>
  );
}