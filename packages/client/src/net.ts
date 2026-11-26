import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { GameAction, PlayerView, Seat } from '@belot/engine';
import { generateToken } from './token.js';
import type { DiscordSession } from './discord.js';

// Mirrors packages/server/src/table.ts (kept local so server code never enters the browser bundle).
export interface PublicSeat {
  name: string;
  connected: boolean;
  bot: boolean;
}
export interface TableMessage {
  seats: (PublicSeat | null)[];
  mySeat: Seat | null;
  view: PlayerView | null;
}

export interface TableApi {
  msg: TableMessage | null;
  connected: boolean;
  dropped: boolean;
  lastError: string | null;
  error: string | null;
  sit(seat: Seat, name: string): void;
  leave(): void;
  addBot(seat: Seat): void;
  removeBot(seat: Seat): void;
  act(a: GameAction): void;
  resetTable(): void;
}

function getToken(): string {
  const slot = new URLSearchParams(location.search).get('slot');
  const key = slot ? `belot-token-slot-${slot}` : 'belot-token';
  try {
    let t = localStorage.getItem(key);
    if (!t) {
      t = generateToken();
      localStorage.setItem(key, t);
    }
    return t;
  } catch {
    return generateToken();
  }
}

export function useTable(session: DiscordSession | null = null): TableApi {
  const [msg, setMsg] = useState<TableMessage | null>(null);
  const [connected, setConnected] = useState(false);
  const [dropped, setDropped] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const errTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const token = session ? '' : getToken();
    const socket = session
      ? io({
          path: '/.proxy/socket.io',
          transports: ['websocket'],
          auth: { room: session.room, accessToken: session.accessToken, guildId: session.guildId ?? undefined },
        })
      : io({ auth: { token } });
    socketRef.current = socket;
    socket.on('connect', () => {
      setConnected(true);
      setDropped(false);
      if (!session) socket.emit('hello', { token });
    });
    socket.on('disconnect', (reason) => {
      setConnected(false);
      if (session && reason === 'io server disconnect') setDropped(true);
    });
    socket.on('table', (m: TableMessage) => {
      clearTimeout(errTimer.current);
      setError(null);
      setMsg(m);
    });
    socket.on('error', (e: { message: string }) => {
      setError(e.message);
      setLastError(e.message);
      clearTimeout(errTimer.current);
      errTimer.current = setTimeout(() => setError(null), 4000);
    });
    return () => {
      clearTimeout(errTimer.current);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [session]);

  const sit = useCallback((seat: Seat, name: string) => socketRef.current?.emit('sit', { seat, name }), []);
  const leave = useCallback(() => socketRef.current?.emit('leave'), []);
  const addBot = useCallback((seat: Seat) => socketRef.current?.emit('addBot', { seat }), []);
  const removeBot = useCallback((seat: Seat) => socketRef.current?.emit('removeBot', { seat }), []);
  const act = useCallback((a: GameAction) => {
    const s = socketRef.current;
    if (!s) return;
    if (a.type === 'continue') s.emit('continue');
    else if (a.type === 'newGame') s.emit('newGame');
    else s.emit('action', a);
  }, []);
  const resetTable = useCallback(() => socketRef.current?.emit('resetTable'), []);

  return { msg, connected, dropped, lastError, error, sit, leave, addBot, removeBot, act, resetTable };
}
