import { DiscordSDK } from '@discord/embedded-app-sdk';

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

export async function startDiscord(): Promise<DiscordSession> {
  const cfgRes = await fetch(apiPath('/api/config', true));
  if (!cfgRes.ok) throw new Error('config failed');
  const cfg = (await cfgRes.json()) as { discordClientId?: string };
  if (!cfg.discordClientId) throw new Error('discord not configured');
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
  const name = (user.global_name ?? user.username) || 'Играч';
  return { room: `dc:${sdk.instanceId}`, accessToken: access_token, guildId: sdk.guildId ?? null, name };
}
