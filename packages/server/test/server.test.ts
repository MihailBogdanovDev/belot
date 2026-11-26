import { afterEach, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import type { GameAction, PlayerView } from '@belot/engine';
import { createServer } from '../src/server.js';
import type { TableMessage } from '../src/table.js';
import type { DiscordAuth } from '../src/discord.js';

let closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.reverse()) await c();
  closers = [];
});

interface Client {
  s: Socket;
  last: TableMessage | null;
  token: string;
}

async function boot() {
  const srv = await createServer(0);
  closers.push(() => srv.close());
  return srv;
}

function connect(
  port: number,
  token: string,
  onMsg?: (c: Client, m: TableMessage) => void,
  room?: string,
  accessToken?: string,
): Client {
  const s = io(`http://localhost:${port}`, {
    transports: ['websocket'],
    forceNew: true,
    ...(room ? { auth: { room, ...(accessToken ? { accessToken } : {}) } } : {}),
  });
  const c: Client = { s, last: null, token };
  s.on('connect', () => s.emit('hello', { token }));
  s.on('table', (m: TableMessage) => {
    c.last = m;
    onMsg?.(c, m);
  });
  closers.push(() => {
    s.close();
  });
  return c;
}

const until = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

function pick(v: PlayerView): GameAction | null {
  const l = v.legal;
  const r = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)]!;
  if (l.canCut) return { type: 'cut', index: 1 + Math.floor(Math.random() * 31) };
  if (l.bids) {
    const opts: GameAction[] = [];
    if (l.bids.pass) opts.push({ type: 'pass' });
    if (l.bids.contra) opts.push({ type: 'contra' });
    if (l.bids.recontra) opts.push({ type: 'recontra' });
    for (const c of l.bids.contracts) opts.push({ type: 'bid', contract: c });
    if (opts.length) return r(opts);
  }
  if (l.cards.length) {
    const card = r(l.cards);
    const decls = l.declarations.length && Math.random() < 0.5 ? [l.declarations[0]!.id] : undefined;
    return { type: 'play', card, ...(decls ? { declarations: decls } : {}) };
  }
  if (l.canContinue && v.seat === 0) return { type: 'continue' };
  return null;
}

describe('server', () => {
  it('plays a full game via random legal moves', async () => {
    const srv = await boot();
    let over = false;
    const clients = [0, 1, 2, 3].map((i) =>
      connect(srv.port, `t${i}`, (c, m) => {
        if (!m.view) return;
        if (m.view.phase === 'gameOver') {
          over = true;
          return;
        }
        const a = pick(m.view);
        if (a) c.s.emit('action', a);
      }),
    );
    await until(() => clients.every((c) => c.s.connected));
    clients.forEach((c, i) => c.s.emit('sit', { seat: i, name: `P${i}` }));
    await until(() => over && clients.every((c) => c.last?.view?.phase === 'gameOver'), 30000);
  }, 40000);

  it('restores seat and hand after reconnect', async () => {
    const srv = await boot();
    const clients = [0, 1, 2, 3].map((i) => connect(srv.port, `t${i}`));
    await until(() => clients.every((c) => c.s.connected));
    clients.forEach((c, i) => c.s.emit('sit', { seat: i, name: `P${i}` }));
    await until(() => clients.every((c) => c.last?.view));
    // deal a bit: cutter cuts so hands exist
    const cutter = clients.find((c) => c.last!.view!.legal.canCut)!;
    cutter.s.emit('action', { type: 'cut', index: 5 });
    await until(() => clients.every((c) => c.last!.view!.hand.length === 5));
    const old = clients[2]!;
    old.s.close();
    await until(() => clients[0]!.last!.seats[2]?.connected === false);
    const again = connect(srv.port, 't2');
    await until(() => again.last?.mySeat === 2);
    expect(again.last!.view!.hand.length).toBeGreaterThan(0);
    expect(again.last!.view!.hand).toEqual(old.last!.view!.hand);
    await until(() => clients[0]!.last!.seats[2]?.connected === true);
  });

  it('rejects bad payloads and events before hello', async () => {
    const srv = await boot();
    const s = io(`http://localhost:${srv.port}`, { transports: ['websocket'], forceNew: true });
    closers.push(() => {
      s.close();
    });
    const errs: string[] = [];
    s.on('error', (e: { message: string }) => errs.push(e.message));
    await until(() => s.connected);
    s.emit('sit', { seat: 0, name: 'A' });
    await until(() => errs.length === 1);
    s.emit('hello', { token: '' });
    await until(() => errs.length === 2);
    s.emit('hello', { token: 'ok' });
    s.emit('sit', { seat: 7, name: 'A' });
    s.emit('sit', { seat: 0, name: '   ' });
    await until(() => errs.length === 4);
  });

  it('restores the seat from handshake auth without hello', async () => {
    const srv = await boot();
    const a = connect(srv.port, 'a');
    await until(() => a.s.connected);
    a.s.emit('sit', { seat: 1, name: 'A' });
    await until(() => a.last?.mySeat === 1);
    a.s.close();
    const s = io(`http://localhost:${srv.port}`, { transports: ['websocket'], forceNew: true, auth: { token: 'a' } });
    closers.push(() => {
      s.close();
    });
    let msg: TableMessage | null = null;
    s.on('table', (m: TableMessage) => (msg = m));
    await until(() => (msg as TableMessage | null)?.mySeat === 1);
  });

  it('ignores a second continue once the hand already advanced', async () => {
    const srv = await boot();
    const clients = [0, 1, 2, 3].map((i) => connect(srv.port, `t${i}`));
    const errs: string[] = [];
    clients.forEach((c) => c.s.on('error', (e: { message: string }) => errs.push(e.message)));
    await until(() => clients.every((c) => c.s.connected));
    clients.forEach((c, i) => c.s.emit('sit', { seat: i, name: `P${i}` }));
    await until(() => clients.every((c) => c.last?.view));
    // drive until handEnd
    const drive = (c: Client) => {
      const v = c.last!.view!;
      const a = pick(v);
      if (a && !(a.type === 'continue')) c.s.emit('action', a);
    };
    const t0 = Date.now();
    while (!clients.every((c) => c.last?.view?.phase === 'handEnd')) {
      if (Date.now() - t0 > 20000) throw new Error('no handEnd');
      const before = clients[0]!.last;
      clients.forEach((c) => c.last?.view && c.last.view.phase !== 'handEnd' && drive(c));
      await new Promise((r) => setTimeout(r, 20));
      void before;
    }
    errs.length = 0;
    const n = clients[0]!.last!.view!.history.length;
    clients[0]!.s.emit('continue');
    clients[1]!.s.emit('continue');
    await until(() => clients.every((c) => c.last!.view!.phase !== 'handEnd'));
    await new Promise((r) => setTimeout(r, 150));
    expect(errs).toEqual([]);
    expect(clients[0]!.last!.view!.history.length).toBe(n);
    expect(clients[0]!.last!.view!.phase).toBe('cut');
  }, 30000);

  it('bot timers are per room', async () => {
    process.env.BOT_DELAY_MS = '20';
    try {
      const srv = await createServer(0, {
        discord: {
          clientId: null,
          exchangeCode: async () => 'x',
          identify: async () => ({ id: 'd', name: 'D' }),
        },
      });
      closers.push(() => srv.close());
      const web = connect(srv.port, 'w');
      const dc = connect(srv.port, 'd', undefined, 'dc:x', 'ok');
      await until(() => web.s.connected && dc.s.connected);
      await until(() => dc.last !== null);
      dc.s.emit('sit', { seat: 0, name: 'D' });
      for (const seat of [1, 2, 3]) dc.s.emit('addBot', { seat });
      await until(() => dc.last?.view?.phase === 'cut');
      // bots in dc:x never leak into / start anything in web
      await new Promise((r) => setTimeout(r, 200));
      expect(web.last?.seats.every((x) => x === null)).toBe(true);
      expect(web.last?.view).toBeNull();
      web.s.emit('sit', { seat: 0, name: 'W' });
      await until(() => web.last?.mySeat === 0);
      expect(dc.last!.seats[0]?.name).toBe('D');
      expect(web.last!.seats[1]).toBeNull();
    } finally {
      delete process.env.BOT_DELAY_MS;
    }
  });

  it('rejects an invalid room id', async () => {
    const srv = await boot();
    const s = io(`http://localhost:${srv.port}`, { transports: ['websocket'], forceNew: true, auth: { room: 'bad room' } });
    closers.push(() => {
      s.close();
    });
    const errs: string[] = [];
    s.on('error', (e: { message: string }) => errs.push(e.message));
    await until(() => errs.length === 1);
  });
});

describe('discord', () => {
  const fakeDiscord = (secret = true): DiscordAuth => ({
    clientId: 'cid-1',
    exchangeCode: async (code) => {
      if (code !== 'good') throw new Error('bad code');
      return 'tok-good';
    },
    identify: async (t) => {
      if (t === 'tok-good') return { id: '42', name: 'Иван' };
      if (t === 'tok-other') return { id: '43', name: 'Петър' };
      throw new Error('invalid');
    },
  });

  async function bootDc(d = fakeDiscord()) {
    const srv = await createServer(0, { discord: d });
    closers.push(() => srv.close());
    return srv;
  }

  function dcConnect(port: number, accessToken: string | undefined, room = 'dc:inst1') {
    const s = io(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      auth: { room, ...(accessToken ? { accessToken } : {}) },
    });
    const c = { s, last: null as TableMessage | null, errors: [] as string[] };
    s.on('table', (m: TableMessage) => (c.last = m));
    s.on('error', (e: { message: string }) => c.errors.push(e.message));
    closers.push(() => {
      s.close();
    });
    return c;
  }

  it('discord user sits with discord name', async () => {
    const { port } = await bootDc();
    const c = dcConnect(port, 'tok-good');
    await until(() => c.last !== null);
    c.s.emit('hello', { token: 'discord:99' }); // must be ignored
    c.s.emit('sit', { seat: 1, name: 'Hacker' });
    await until(() => c.last!.seats[1] !== null);
    expect(c.last!.seats[1]!.name).toBe('Иван');
  });

  it('discord user reconnects to same seat', async () => {
    const { port } = await bootDc();
    const a = dcConnect(port, 'tok-good');
    await until(() => a.last !== null);
    a.s.emit('sit', { seat: 2, name: 'x' });
    await until(() => a.last!.seats[2] !== null);
    a.s.close();
    const b = dcConnect(port, 'tok-good');
    await until(() => b.last !== null);
    expect(b.last!.mySeat).toBe(2);
  });

  it('rejects bad discord token', async () => {
    const { port } = await bootDc();
    const bad = dcConnect(port, 'nope');
    const none = dcConnect(port, undefined);
    await until(() => bad.errors.length > 0 && none.errors.length > 0);
    expect(bad.errors[0]).toBe('Discord входът не успя');
    await until(() => !bad.s.connected && !none.s.connected);
    expect(bad.last).toBeNull();
  });

  it('failed discord auth cannot pick a token or sit', async () => {
    const { port } = await bootDc();
    const obs = dcConnect(port, 'tok-other');
    await until(() => obs.last !== null);
    for (const tok of ['nope', undefined]) {
      const c = dcConnect(port, tok);
      c.s.on('connect', () => {
        c.s.emit('hello', { token: 'x' });
        c.s.emit('sit', { seat: 0, name: 'Hacker' });
      });
      await until(() => c.errors.length > 0);
      expect(c.last).toBeNull();
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(obs.last!.seats.every((x) => x === null)).toBe(true);
  });

  it('web room rejects client tokens in the discord namespace', async () => {
    const { port } = await bootDc();
    const c = connect(port, 'discord:42');
    const errs: string[] = [];
    c.s.on('error', (e: { message: string }) => errs.push(e.message));
    await until(() => errs.length > 0);
    expect(c.last).toBeNull();
  });

  it('token endpoint without secret', async () => {
    const { port } = await bootDc(); // injected fake => configured; use env-less default instead
    const saved = [process.env.DISCORD_CLIENT_ID, process.env.DISCORD_CLIENT_SECRET];
    process.env.DISCORD_CLIENT_ID = 'only-id';
    delete process.env.DISCORD_CLIENT_SECRET;
    const srv = await createServer(0).finally(() => {
      for (const [k, v] of [['DISCORD_CLIENT_ID', saved[0]], ['DISCORD_CLIENT_SECRET', saved[1]]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    closers.push(() => srv.close());
    const r = await fetch(`http://localhost:${srv.port}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'x' }),
    });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'discord not configured' });
    const bad = await fetch(`http://localhost:${port}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(bad.status).toBe(400);
  });

  it('token endpoint exchanges code and maps failure to 502', async () => {
    const { port } = await bootDc();
    const post = (code: string) =>
      fetch(`http://localhost:${port}/api/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
    const ok = await post('good');
    expect(await ok.json()).toEqual({ access_token: 'tok-good' });
    expect((await post('bad')).status).toBe(502);
  });

  it('config endpoint returns client id', async () => {
    const { port } = await bootDc();
    const r = await fetch(`http://localhost:${port}/api/config`);
    expect(await r.json()).toEqual({ discordClientId: 'cid-1' });
  });
});
