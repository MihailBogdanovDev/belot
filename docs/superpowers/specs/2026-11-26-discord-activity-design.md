# Belot as a Discord Activity — Design

Date: 2026-11-26. Builds on [2026-11-17-belot-design.md](2026-11-17-belot-design.md).

## Intent
Mihail and friends already talk in Discord voice channels. They want to start Belot from the voice channel's Activities (rocket) menu and play inside Discord, on desktop and phone, without sharing a link. The existing website at belot.fly.dev keeps working.

## Goals
- Launch "Белот" as a Discord Activity in a voice channel; the existing React client runs inside Discord's iframe.
- Players are identified by their Discord account: name (server nickname or global name) filled automatically, no name box, no lost seats on device change.
- Each Activity instance (one per voice channel session) has its own table. The website keeps its own single table.
- Same rules, same UI, same bots ("Добави бот").
- Hosting stays on Fly.io (one machine), no extra cost.

## Non-goals
- Discord bot / slash commands, rich presence, avatars on the table, spectators, voice features, persistence across server restarts, App Directory publishing (private app for Mihail's servers only).

## Anti-goals
- Breaking the website version.
- Leaking the Discord client secret to the browser.
- Two voice channels sharing one table.

## Approaches
Chosen in conversation: **Discord Activity (Embedded App SDK)** over a `/belot` link bot. Rationale: play happens inside the call; the link bot only shortcuts to the website.

## How it works
- **Discord app (Mihail creates, I guide):** Developer Portal app with Activities enabled; URL mapping root `/` → `belot.fly.dev`; OAuth2 redirect configured; client ID public, client secret stored as Fly secret `DISCORD_CLIENT_SECRET` (+ `DISCORD_CLIENT_ID`).
- **Client detection:** running inside Discord ⇔ `frame_id` query param present. Then:
  1. `new DiscordSDK(clientId)`, `await ready()`.
  2. `authorize({ scope: ['identify', 'guilds.members.read'] })` → code.
  3. `POST /api/discord/token { code }` → server exchanges code with Discord using the secret → access token.
  4. `authenticate({ access_token })` → user (id, global name); nickname via guild member if available, else global name, else username.
  5. Socket.IO connects through Discord's proxy (`/.proxy/` path via `patchUrlMappings`) with handshake auth `{ room: instanceId, accessToken }`.
- **Server identity in Discord mode:** server verifies the access token by calling Discord `GET /users/@me` (cached per token), uses `discord:<userId>` as the player token and the Discord name as seat name. Client-generated tokens are ignored for Discord rooms.
- **Rooms (multi-table):** server holds `Map<roomId, Table>`. Website uses room `web`. Discord uses `dc:<instanceId>`. Socket.IO rooms scope broadcasts; bot timers per table. Empty Discord rooms (no connected humans) are deleted after 30 min.
- **Seating:** existing join screen, name box hidden in Discord (name comes from Discord). Players pick seats (so they choose partners); "Добави бот" works as today.
- **UI in iframe:** no layout changes expected; check desktop and mobile Discord sizes.

## Risk to retire first (spike)
Socket.IO (websocket transport) through Discord's proxy is not confirmed. First build step: minimal Activity that connects and receives a `table` message. If Socket.IO fails, fall back to `transports: ['polling']` or plain WebSocket via the proxy path; decide before the rest.

**Outcome (2026-11-27):** Socket.IO with `transports: ['websocket']` on path `/.proxy/socket.io` works through Discord's proxy. Tested live on belot.fly.dev from a voice channel: the Activity loads, shows the Discord name, and seating, bots and play work. No polling fallback needed.

## Left to the builder
Exact module layout for rooms, token-verification cache, how the client passes room/name, cleanup timer details, local Discord dev setup (cloudflared tunnel for testing).
