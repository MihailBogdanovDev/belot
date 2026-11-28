export interface DiscordIdentity {
  id: string;
  name: string;
}

export interface DiscordAuth {
  clientId: string | null;
  exchangeCode(code: string): Promise<string>;
  identify(accessToken: string, guildId?: string): Promise<DiscordIdentity>;
}

const API = 'https://discord.com/api';
const CACHE_MS = 10 * 60 * 1000;
const FAIL_MS = 60 * 1000;
const MAX_CACHE = 1000;
const TIMEOUT_MS = 10_000;

export function createDiscordAuth(
  env: { clientId?: string; clientSecret?: string },
  fetchFn: typeof fetch = fetch,
): DiscordAuth {
  const failed = new Map<string, number>();
  const cache = new Map<string, { at: number; identity: DiscordIdentity }>();

  const pickName = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    const t = v.trim().slice(0, 20).trim();
    return t.length > 0 ? t : null;
  };

  return {
    clientId: env.clientId || null,

    async exchangeCode(code) {
      if (!env.clientId || !env.clientSecret) throw new Error('discord not configured');
      const res = await fetchFn(`${API}/oauth2/token`, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: env.clientId,
          client_secret: env.clientSecret,
          grant_type: 'authorization_code',
          code,
        }),
      });
      if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
      const data: unknown = await res.json();
      const tok = typeof data === 'object' && data !== null ? (data as { access_token?: unknown }).access_token : undefined;
      if (typeof tok !== 'string' || tok.length === 0) throw new Error('token exchange failed: no access_token');
      return tok;
    },

    async identify(accessToken, guildId) {
      const key = `${guildId ?? ''}|${accessToken}`;
      const now = Date.now();
      const hit = cache.get(key);
      if (hit && now - hit.at < CACHE_MS) return hit.identity;

      const failedAt = failed.get(accessToken);
      if (failedAt !== undefined && now - failedAt < FAIL_MS) throw new Error('identify failed (cached)');

      if (!env.clientId) throw new Error('discord not configured');
      const rejectToken = (msg: string): never => {
        if (!failed.has(accessToken) && failed.size >= MAX_CACHE) failed.delete(failed.keys().next().value as string);
        failed.set(accessToken, now);
        throw new Error(msg);
      };
      const headers = { Authorization: `Bearer ${accessToken}` };
      // The token must have been issued to our own application.
      const appRes = await fetchFn(`${API}/oauth2/@me`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!appRes.ok) {
        if (appRes.status === 401 || appRes.status === 403) rejectToken(`identify failed: ${appRes.status}`);
        throw new Error(`identify failed: ${appRes.status}`);
      }
      const appInfo = (await appRes.json()) as { application?: { id?: unknown } };
      if (appInfo?.application?.id !== env.clientId) rejectToken('identify failed: foreign token');
      let u: { id?: unknown; username?: unknown; global_name?: unknown };
      const res = await fetchFn(`${API}/users/@me`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) {
        // Only definitive auth rejections are cached; timeouts, 5xx and network errors are transient.
        if (res.status === 401 || res.status === 403) rejectToken(`identify failed: ${res.status}`);
        throw new Error(`identify failed: ${res.status}`);
      }
      u = (await res.json()) as typeof u;
      if (typeof u.id !== 'string' || u.id.length === 0) throw new Error('identify failed: no id');

      let nick: string | null = null;
      if (guildId) {
        try {
          const m = await fetchFn(`${API}/users/@me/guilds/${encodeURIComponent(guildId)}/member`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
          if (m.ok) nick = pickName(((await m.json()) as { nick?: unknown }).nick);
        } catch {
          /* nickname is optional */
        }
      }
      const name = nick ?? pickName(u.global_name) ?? pickName(u.username) ?? 'Играч';
      const identity = { id: u.id as string, name };
      if (cache.size >= MAX_CACHE) {
        for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
        if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
      }
      cache.set(key, { at: now, identity });
      return identity;
    },
  };
}
