import { bg } from './i18n/bg.js';

export interface DiscordSession {
  room: string;
  accessToken: string;
  guildId: string | null;
  name: string;
}

export function isDiscord(search: string = location.search): boolean {
  return new URLSearchParams(search).has('frame_id');
}

export function apiPath(p: string, discord: boolean): string {
  return discord ? `/.proxy${p}` : p;
}

let pending: Promise<DiscordSession> | null = null;

const STEP_MS = 20000;

/** Rejects if `p` does not settle within STEP_MS. Used for ready() and network steps, never for the consent dialog. */
function timed<T>(p: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`discord ${what} timed out`)), STEP_MS);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** Memoised (StrictMode-safe). Each network step and ready() has its own 20 s timeout; authorize (user consent) has none. */
export function startDiscord(): Promise<DiscordSession> {
  if (!pending) {
    const p = doStart();
    pending = p;
    p.catch((e) => console.error('Discord start failed:', e));
  }
  return pending;
}

/** Drops the memoised attempt so the next startDiscord() re-runs the whole auth flow. */
export function resetDiscord(): void {
  pending = null;
}

async function doStart(): Promise<DiscordSession> {
  const cfgRes = await timed(fetch(apiPath('/api/config', true)), 'config');
  if (!cfgRes.ok) throw new Error('config failed');
  const cfg = (await timed(cfgRes.json(), 'config')) as { discordClientId?: string };
  if (!cfg.discordClientId) throw new Error('discord not configured');
  const { DiscordSDK } = await import('@discord/embedded-app-sdk');
  const sdk = new DiscordSDK(cfg.discordClientId);
  await timed(sdk.ready(), 'ready');
  const { code } = await sdk.commands.authorize({
    client_id: cfg.discordClientId,
    response_type: 'code',
    state: '',
    prompt: 'none',
    scope: ['identify', 'guilds.members.read'],
  });
  const tokRes = await timed(
    fetch(apiPath('/api/token', true), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }),
    'token',
  );
  if (!tokRes.ok) throw new Error('token exchange failed');
  const { access_token } = (await timed(tokRes.json(), 'token')) as { access_token: string };
  const auth = await timed(sdk.commands.authenticate({ access_token }), 'authenticate');
  const user = auth.user;
  const name = (user.global_name ?? user.username) || bg.playerFallback;
  return { room: `dc:${sdk.instanceId}`, accessToken: access_token, guildId: sdk.guildId ?? null, name };
}
