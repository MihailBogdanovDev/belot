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

/** Memoised (StrictMode-safe) with a 20 s timeout. */
export function startDiscord(): Promise<DiscordSession> {
  if (!pending) {
    pending = Promise.race([
      doStart(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('discord start timed out')), 20000)),
    ]);
    pending.catch((e) => console.error('Discord start failed:', e));
  }
  return pending;
}

async function doStart(): Promise<DiscordSession> {
  const cfgRes = await fetch(apiPath('/api/config', true));
  if (!cfgRes.ok) throw new Error('config failed');
  const cfg = (await cfgRes.json()) as { discordClientId?: string };
  if (!cfg.discordClientId) throw new Error('discord not configured');
  const { DiscordSDK } = await import('@discord/embedded-app-sdk');
  const sdk = new DiscordSDK(cfg.discordClientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: cfg.discordClientId,
    response_type: 'code',
    state: '',
    prompt: 'none',
    scope: ['identify', 'guilds.members.read'],
  });
  const tokRes = await fetch(apiPath('/api/token', true), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!tokRes.ok) throw new Error('token exchange failed');
  const { access_token } = (await tokRes.json()) as { access_token: string };
  const auth = await sdk.commands.authenticate({ access_token });
  const user = auth.user;
  const name = (user.global_name ?? user.username) || bg.playerFallback;
  return { room: `dc:${sdk.instanceId}`, accessToken: access_token, guildId: sdk.guildId ?? null, name };
}
