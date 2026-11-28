import { existsSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import type { GameAction, Rng, Seat } from '@belot/engine';
import { Rooms, WEB_ROOM, isRoomId } from './rooms.js';
import { createDiscordAuth, type DiscordAuth } from './discord.js';

const cryptoRng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

export async function createServer(
  port: number,
  opts: { discord?: DiscordAuth } = {},
): Promise<{ port: number; close(): Promise<void> }> {
  const discord =
    opts.discord ??
    createDiscordAuth({ clientId: process.env.DISCORD_CLIENT_ID, clientSecret: process.env.DISCORD_CLIENT_SECRET });
  const discordConfigured =
    opts.discord !== undefined || (!!process.env.DISCORD_CLIENT_ID && !!process.env.DISCORD_CLIENT_SECRET);
  const app = express();
  app.use(express.json());
  app.get('/api/config', (_req, res) => {
    res.json({ discordClientId: discord.clientId });
  });
  app.post('/api/token', async (req, res) => {
    const code: unknown = isObj(req.body) ? req.body.code : undefined;
    if (typeof code !== 'string' || code.length === 0 || code.length > 2000) {
      res.status(400).json({ error: 'bad request' });
      return;
    }
    if (!discordConfigured) {
      res.status(503).json({ error: 'discord not configured' });
      return;
    }
    try {
      res.json({ access_token: await discord.exchangeCode(code) });
    } catch {
      res.status(502).json({ error: 'discord token exchange failed' });
    }
  });
  const distUrl = new URL('../../client/dist/', import.meta.url);
  if (existsSync(distUrl)) {
    const dist = fileURLToPath(distUrl);
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile('index.html', { root: dist }));
  }
  const http = createHttpServer(app);
  const io = new Server(http);
  const rooms = new Rooms(cryptoRng);
  const sessions = new Map<string, { token: string; room: string; name?: string }>(); // socket.id -> identity

  const botDelay = Number(process.env.BOT_DELAY_MS ?? 900);
  const botTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // One bot move per tick, so humans can follow what the bots play.
  const scheduleBots = (room: string) => {
    if (botTimers.has(room)) return;
    botTimers.set(
      room,
      setTimeout(() => {
        botTimers.delete(room);
        if (rooms.has(room) && rooms.get(room).stepBots()) broadcast(room);
      }, botDelay),
    );
  };

  const broadcast = (room: string) => {
    const table = rooms.get(room);
    for (const [id, s] of io.sockets.sockets) {
      const sess = sessions.get(id);
      if (sess && sess.room === room) s.emit('table', table.messageFor(sess.token));
    }
    scheduleBots(room);
  };

  const sweepTimer = setInterval(() => {
    for (const id of rooms.sweep((r) => io.sockets.adapter.rooms.has(r))) {
      const t = botTimers.get(id);
      if (t) clearTimeout(t);
      botTimers.delete(id);
    }
  }, 5 * 60 * 1000);

  const seatArg = (p: unknown): Seat | null => {
    const seat = isObj(p) ? p.seat : undefined;
    return typeof seat === 'number' && Number.isInteger(seat) && seat >= 0 && seat <= 3 ? (seat as Seat) : null;
  };

  io.on('connection', (socket: Socket) => {
    const fail = (message: string) => socket.emit('error', { message });
    const auth: unknown = socket.handshake.auth;
    const wanted = isObj(auth) ? auth.room : undefined;
    if (wanted !== undefined && !isRoomId(wanted)) {
      fail('Невалидна стая');
      socket.disconnect(true);
      return;
    }
    const room = wanted ?? WEB_ROOM;
    const isDc = room.startsWith('dc:');
    const enter = () => {
      rooms.get(room);
      rooms.touch(room);
      socket.join(room);
    };
    if (!isDc) enter(); // dc rooms are created only after the access token is verified
    const withToken = (fn: (token: string) => string | null | void) => {
      const token = sessions.get(socket.id)?.token;
      if (!token) return fail('Първо трябва да се представиш');
      const err = fn(token);
      if (err) return fail(err);
      rooms.touch(room);
      broadcast(room);
    };

    const register = (token: string, name?: string) => {
      sessions.set(socket.id, { token, room, name });
      rooms.get(room).hello(token);
    };

    const identify = (p: unknown): string | null => {
      const token = p;
      if (typeof token !== 'string' || token.length === 0 || token.length > 100) return 'Невалиден токен';
      if (token.startsWith('discord:')) return 'Невалиден токен';
      const old = sessions.get(socket.id)?.token;
      if (old === token) return null;
      if (old) rooms.get(room).disconnect(old);
      register(token);
      return null;
    };

    if (isDc) {
      // Discord rooms: identity comes only from a verified access token (async).
      const accessToken = isObj(auth) ? auth.accessToken : undefined;
      const guildId = isObj(auth) && typeof auth.guildId === 'string' && auth.guildId.length <= 100 ? auth.guildId : undefined;
      if (typeof accessToken !== 'string' || accessToken.length === 0 || accessToken.length > 2000) {
        fail('Discord входът не успя');
        socket.disconnect(true);
      } else {
        const denied = () => {
          fail('Discord входът не успя');
          socket.disconnect(true);
        };
        discord
          .identify(accessToken, guildId)
          .then((who) => {
            if (!socket.connected || sessions.has(socket.id)) return;
            enter();
            register(`discord:${who.id}`, who.name);
            broadcast(room);
          })
          .catch(denied);
      }
    } else if (isObj(auth) && typeof auth.token === 'string' && !identify(auth.token)) {
      // Token in the handshake: identified before any buffered emit can arrive.
      broadcast(room);
    } else if (isObj(auth) && auth.token !== undefined) {
      fail('Невалиден токен');
    }

    socket.on('hello', (p: unknown) => {
      if (isDc) return; // dc identity comes from the handshake only
      const err = identify(isObj(p) ? p.token : undefined);
      if (err) return fail(err);
      broadcast(room);
    });

    socket.on('sit', (p: unknown) => {
      withToken((token) => {
        if (!isObj(p)) return 'Невалидна заявка';
        const verified = sessions.get(socket.id)?.name;
        const seat = p.seat;
        if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 0 || seat > 3) return 'Невалидно място';
        const name = verified?.slice(0, 20) ?? (typeof p.name === 'string' ? p.name.trim() : '');
        if (name.length < 1 || name.length > 20) return 'Невалидно име';
        return rooms.get(room).sit(token, seat as Seat, name);
      });
    });

    socket.on('leave', () => withToken((token) => rooms.get(room).leave(token)));
    socket.on('addBot', (p: unknown) =>
      withToken(() => {
        const seat = seatArg(p);
        return seat === null ? 'Невалидно място' : rooms.get(room).addBot(seat);
      }),
    );
    socket.on('removeBot', (p: unknown) =>
      withToken(() => {
        const seat = seatArg(p);
        return seat === null ? 'Невалидно място' : rooms.get(room).removeBot(seat);
      }),
    );
    const advance = (type: 'continue' | 'newGame') => {
      const token = sessions.get(socket.id)?.token;
      if (token && rooms.get(room).isStaleAdvance(token, type)) return; // duplicate click from another seat: ignore silently
      withToken((t) => rooms.get(room).act(t, { type }));
    };
    socket.on('action', (p: unknown) => {
      const type = isObj(p) ? p.type : undefined;
      if (type === 'continue' || type === 'newGame') return advance(type);
      withToken((token) => rooms.get(room).act(token, p as GameAction));
    });
    socket.on('continue', () => advance('continue'));
    socket.on('newGame', () => advance('newGame'));
    socket.on('resetTable', () =>
      withToken((token) => {
        if (!rooms.get(room).isSeated(token)) return 'Не си седнал';
        rooms.get(room).reset();
      }),
    );

    socket.on('disconnect', () => {
      const token = sessions.get(socket.id)?.token;
      sessions.delete(socket.id);
      if (token) {
        rooms.get(room).disconnect(token);
        broadcast(room);
      }
    });
  });

  await new Promise<void>((resolve) => http.listen(port, resolve));
  return {
    port: (http.address() as AddressInfo).port,
    close: async () => {
      clearInterval(sweepTimer);
      for (const t of botTimers.values()) clearTimeout(t);
      botTimers.clear();
      await io.close(); // closes the http server too
    },
  };
}
