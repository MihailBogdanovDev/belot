import { describe, expect, it } from 'vitest';
import { createDiscordAuth } from '../src/discord.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const APP_OK = { 'https://discord.com/api/oauth2/@me': () => json({ application: { id: 'c' } }) };

function fakeFetch(routes0: Record<string, () => Response>) {
  const routes: Record<string, () => Response> = { ...APP_OK, ...routes0 };
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const r = routes[u];
    return r ? r() : json({}, 404);
  }) as typeof fetch;
  return { fn, calls };
}

describe('discord auth', () => {
  it('exchanges code', async () => {
    const f = fakeFetch({ 'https://discord.com/api/oauth2/token': () => json({ access_token: 'tok' }) });
    const d = createDiscordAuth({ clientId: 'cid', clientSecret: 'sec' }, f.fn);
    expect(await d.exchangeCode('abc')).toBe('tok');
    const body = new URLSearchParams(String(f.calls[0]!.init!.body));
    expect(Object.fromEntries(body)).toEqual({
      client_id: 'cid',
      client_secret: 'sec',
      grant_type: 'authorization_code',
      code: 'abc',
    });
    expect(f.calls[0]!.init!.method).toBe('POST');
  });

  it('identify uses nick, then global_name, then username', async () => {
    const me = { id: '7', username: 'user', global_name: 'Global' };
    const f = fakeFetch({
      'https://discord.com/api/users/@me': () => json(me),
      'https://discord.com/api/users/@me/guilds/g1/member': () => json({ nick: 'Nick' }),
    });
    const d = createDiscordAuth({ clientId: 'c', clientSecret: 's' }, f.fn);
    expect(await d.identify('t1', 'g1')).toEqual({ id: '7', name: 'Nick' });
    expect(await d.identify('t2')).toEqual({ id: '7', name: 'Global' });
    me.global_name = null as unknown as string;
    expect(await d.identify('t3')).toEqual({ id: '7', name: 'user' });
    expect(f.calls.find((c) => c.url.endsWith('/users/@me'))!.init!.headers).toEqual({ Authorization: 'Bearer t1' });
  });

  it('identify trims names to 20 chars and ignores member failure', async () => {
    const f = fakeFetch({
      'https://discord.com/api/users/@me': () => json({ id: '1', username: 'x'.repeat(40) }),
    });
    const d = createDiscordAuth({ clientId: 'c' }, f.fn);
    expect((await d.identify('t', 'g')).name).toBe('x'.repeat(20));
  });

  it('identify caches per token', async () => {
    const f = fakeFetch({ 'https://discord.com/api/users/@me': () => json({ id: '1', username: 'a' }) });
    const d = createDiscordAuth({ clientId: 'c' }, f.fn);
    await d.identify('t');
    await d.identify('t');
    expect(f.calls).toHaveLength(2);
    await d.identify('other');
    expect(f.calls).toHaveLength(4);
  });

  it('identify throws on 401', async () => {
    const f = fakeFetch({ 'https://discord.com/api/users/@me': () => json({}, 401) });
    const d = createDiscordAuth({ clientId: 'c' }, f.fn);
    await expect(d.identify('bad')).rejects.toThrow();
  });

  it('caches failed tokens briefly', async () => {
    const f = fakeFetch({ 'https://discord.com/api/users/@me': () => json({}, 401) });
    const d = createDiscordAuth({ clientId: 'c' }, f.fn);
    await expect(d.identify('bad')).rejects.toThrow();
    await expect(d.identify('bad')).rejects.toThrow();
    expect(f.calls).toHaveLength(2);
  });

  it('does not cache transient failures', async () => {
    const f = fakeFetch({ 'https://discord.com/api/users/@me': () => json({}, 500) });
    const d = createDiscordAuth({ clientId: 'c' }, f.fn);
    await expect(d.identify('t')).rejects.toThrow();
    await expect(d.identify('t')).rejects.toThrow();
    expect(f.calls).toHaveLength(4);
  });

  it('rejects a token issued to a foreign application (cached)', async () => {
    const f = fakeFetch({
      'https://discord.com/api/oauth2/@me': () => json({ application: { id: 'other' } }),
      'https://discord.com/api/users/@me': () => json({ id: '1', username: 'a' }),
    });
    const d = createDiscordAuth({ clientId: 'c' }, f.fn);
    await expect(d.identify('foreign')).rejects.toThrow(/foreign/);
    await expect(d.identify('foreign')).rejects.toThrow();
    expect(f.calls.map((c) => c.url)).toEqual(['https://discord.com/api/oauth2/@me']);
  });
});
