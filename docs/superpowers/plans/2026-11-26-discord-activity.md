# Discord Activity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Launch Belot as a Discord Activity in voice channels, one table per Activity instance, players identified by Discord; website keeps working.

**Architecture:** Server gains rooms (`web` + `dc:<instanceId>`), each its own `Table` with room-scoped broadcasts and bot timer. A small Discord module exchanges the OAuth code and verifies access tokens server-side. The client detects Discord (`frame_id` query param), runs the Embedded App SDK handshake, then connects Socket.IO through Discord's `/.proxy` path with `{ room, accessToken, guildId }`.

**Tech Stack:** existing (Node 22, TS, Express, Socket.IO 4, React, Vite, Vitest) + `@discord/embedded-app-sdk` (client only).

**Spec:** `docs/superpowers/specs/2026-11-26-discord-activity-design.md` (base spec `docs/superpowers/specs/2026-11-17-belot-design.md`).

## Global Constraints

- **No deploys to Fly without Mihail's explicit go-ahead** (games may be in progress; a deploy restarts the only machine).
- Client secret only on the server: env `DISCORD_CLIENT_SECRET`; client ID from env `DISCORD_CLIENT_ID`, served to the browser by `GET /api/config` (no client rebuild per app).
- Website behaviour unchanged: no `room` in handshake ⇒ room `web`, existing token flow.
- Discord rooms: id `dc:<instanceId>`; player token `discord:<userId>`; seat name = guild nickname ?? global_name ?? username (max 20 chars), never the client-sent name.
- Empty Discord room (no connected humans) deleted after 30 min; `web` never deleted.
- All new user-visible strings in `packages/client/src/i18n/bg.ts`.
- Spec says spike the proxy connection first; it is deferred to Task 4 because it needs Mihail's Discord portal setup. Only Task 3's Socket.IO transport options may change as a result.
- Commits end with the Co-Authored-By trailer from the implementer's own system reminder.

## Review Focus

1. Same Discord user on two devices ⇒ same seat and hand (token `discord:<id>`) — Task 2 test `discord user reconnects to same seat`.
2. Invalid/expired access token ⇒ `error` event, socket gets no seat — Task 2 test `rejects bad discord token`.
3. Two voice channels ⇒ independent tables — Task 1 test `rooms are isolated`.
4. Server missing Discord env ⇒ `/api/token` 503 with message, website unaffected — Task 2 test `token endpoint without secret`.
5. A bot timer in one room never moves bots in another — Task 1 test `bot timers are per room`.

---

### Task 1: Rooms on the server

**Files:**
- Create: `packages/server/src/rooms.ts`
- Modify: `packages/server/src/table.ts` (add `hasConnectedHumans(): boolean`), `packages/server/src/server.ts`
- Test: `packages/server/test/rooms.test.ts`, extend `packages/server/test/server.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export class Rooms {
    constructor(rng: Rng, now?: () => number);
    get(roomId: string): Table;              // creates lazily
    touch(roomId: string): void;             // mark activity
    sweep(): string[];                       // deletes dc:* rooms idle (no connected humans) > 30 min; returns deleted ids
    has(roomId: string): boolean;
  }
  export const WEB_ROOM = 'web';
  export function isRoomId(x: unknown): x is string; // 'web' | /^dc:[A-Za-z0-9_-]{1,100}$/
  ```
- server.ts: socket stores `{ token, room }`; `socket.join(room)`; `broadcast(room)` emits only to sockets in that room; bot timer Map keyed by room; handshake `auth.room` absent ⇒ `web`; sweep every 5 min via `setInterval` (cleared in `close`).

- [ ] **Step 1: Failing tests** — `rooms.test.ts`: `creates rooms lazily and returns same table`; `rooms are isolated` (sit in `dc:a` not visible in `dc:b`); `sweep deletes idle dc rooms after 30 min, keeps web and active rooms` (injected `now`). `server.test.ts`: `bot timers are per room` (room `dc:x` with 3 bots + human, room `web` untouched: web phase stays null); existing web tests unchanged.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` all green; `tsc --noEmit` server clean.
- [ ] **Step 5:** Commit `feat(server): rooms for multiple tables`.

---

### Task 2: Discord auth on the server

**Files:**
- Create: `packages/server/src/discord.ts`
- Modify: `packages/server/src/server.ts`, `packages/server/src/index.ts`
- Test: `packages/server/test/discord.test.ts`, extend `server.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface DiscordIdentity { id: string; name: string }
  export interface DiscordAuth {
    clientId: string | null;
    exchangeCode(code: string): Promise<string>;                          // → access_token
    identify(accessToken: string, guildId?: string): Promise<DiscordIdentity>; // throws on invalid
  }
  export function createDiscordAuth(env: { clientId?: string; clientSecret?: string }, fetchFn?: typeof fetch): DiscordAuth;
  ```
  - `exchangeCode`: POST `https://discord.com/api/oauth2/token` form `client_id, client_secret, grant_type=authorization_code, code`.
  - `identify`: GET `https://discord.com/api/users/@me` (Bearer); if `guildId`, GET `/users/@me/guilds/{guildId}/member` for `nick` (ignore failure). Cache by token 10 min. Name trimmed to 20 chars.
- `createServer(port, opts?: { discord?: DiscordAuth })` — default from env `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET`.
- HTTP: `app.use(express.json())`; `GET /api/config` → `{ discordClientId: string | null }`; `POST /api/token { code }` → `{ access_token }` | 400 bad body | 503 `{ error: 'discord not configured' }` when no secret | 502 on Discord failure.
- Socket: handshake `auth = { room: 'dc:…', accessToken, guildId? }` ⇒ `identify` ⇒ token `discord:<id>`, name kept per token; `sit` in a dc room ignores client name. Failure ⇒ `error` `{ message: 'Discord входът не успя' }` and no identity.

- [ ] **Step 1: Failing tests** — `discord.test.ts` with fake fetch: `exchanges code`; `identify uses nick, then global_name, then username`; `identify caches per token`; `identify throws on 401`. `server.test.ts` with injected fake `DiscordAuth`: `discord user sits with discord name`; `discord user reconnects to same seat`; `rejects bad discord token`; `token endpoint without secret` (503) and `config endpoint returns client id`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npm test` green, tsc clean.
- [ ] **Step 5:** Commit `feat(server): discord oauth and identity`.

---

### Task 3: Client Discord mode

**Files:**
- Create: `packages/client/src/discord.ts`
- Modify: `packages/client/src/net.ts`, `packages/client/src/App.tsx`, `packages/client/src/components/JoinScreen.tsx`, `packages/client/src/i18n/bg.ts`, `packages/client/package.json` (add `@discord/embedded-app-sdk`)
- Test: `packages/client/test/discord.test.ts`

**Interfaces:**
- Consumes: `/api/config`, `/api/token`, handshake from Task 2.
- Produces:
  ```ts
  export function isDiscord(search?: string): boolean;     // true iff 'frame_id' param present
  export function apiPath(p: string, discord: boolean): string; // discord ? `/.proxy${p}` : p
  export interface DiscordSession { room: string; accessToken: string; guildId: string | null; name: string }
  export async function startDiscord(): Promise<DiscordSession>; // config → new DiscordSDK(id) → ready → authorize({client_id, response_type:'code', state:'', prompt:'none', scope:['identify','guilds.members.read']}) → POST token → authenticate → { room:`dc:${sdk.instanceId}`, … }
  ```
  - `useTable(session: DiscordSession | null)`: Discord ⇒ `io({ path: '/.proxy/socket.io', transports: ['websocket'], auth: { room, accessToken, guildId } })`, no `hello` token; web ⇒ unchanged.
  - App: in Discord, show `bg.discordConnecting` until `startDiscord` resolves, `bg.discordFailed` on error; pass session to `useTable`.
  - JoinScreen prop `fixedName?: string`: hides the name input and uses it.
  - bg: `discordConnecting: 'Свързване с Discord…'`, `discordFailed: 'Неуспешно свързване с Discord'`.

- [ ] **Step 1: Failing tests** — `isDiscord('?frame_id=1&instance_id=2') === true`, `isDiscord('?slot=2') === false`; `apiPath('/api/token', true) === '/.proxy/api/token'`, `apiPath('/api/token', false) === '/api/token'`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** client tests + `npm run build` + root `npm test` green; manual: website at `npm run dev` still works (sit, add bots, play a trick).
- [ ] **Step 5:** Commit `feat(client): discord activity mode`.

---

### Task 4: Play from memory (hide reveals and history)

Mihail: players must follow the cards themselves; nobody should see declared cards, past tricks, or a log of who called what.

**Files:** Modify `packages/engine/src/view.ts`, `packages/engine/test/game.test.ts`, `packages/client/src/components/{Table.tsx,Announcements.tsx,Opponent.tsx,LastTrick.tsx}`, `packages/client/src/styles.css`

- Engine `viewFor`: `revealedDeclarations` is always `[]` (declared cards never sent to clients; scoring still uses them server-side). `announcements` only contains entries from the **current trick** (enough for the 3 s speech bubble at the moment of calling).
- Client: remove the "Анонси" side log, the revealed declaration mini-cards under names, and the "Последна взятка" peek button. Keep the 3 s bubble when someone calls (that is the spoken call-out), and keep the 1.2 s hold of a just-finished trick in the centre.
- Hand-end and game-over breakdowns stay (they are after the hand).

- [ ] **Step 1: Failing tests** — `view never reveals declared cards` (after trick 1, `viewFor(s,1).revealedDeclarations` is `[]` and seat 0's declared card ids are absent from `JSON.stringify(viewFor(s,1))` except cards already played); `announcements only for current trick` (after trick 1 completes, `announcements` is `[]`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement engine + client. **Step 4:** `npm test`, `npm run build` green; update existing tests that asserted reveals. **Step 5:** Commit `feat: play from memory — hide declared cards, call log and last-trick peek`.

### Task 5: Live Discord test (needs Mihail)

- [ ] **Step 1 (Mihail):** Developer Portal → New Application "Белот" → Activities → enable; OAuth2 → add redirect `https://127.0.0.1`; copy Application ID and Client Secret. Install the app to a test server (Installation → guild install).
- [ ] **Step 2:** Run locally `DISCORD_CLIENT_ID=… DISCORD_CLIENT_SECRET=… PORT=3999 npm start` (Mihail runs this so the secret stays with him) + `cloudflared tunnel --url http://localhost:3999`; Portal URL Mappings: `/` → tunnel host.
- [ ] **Step 3:** Mihail launches the Activity in a voice channel (Developer Mode on). Verify: loads, Discord name shown, sit, add 3 bots, play a hand; second account/device in the same call sees the same table; a different voice channel gets a fresh table.
- [ ] **Step 4:** If Socket.IO over websocket fails through the proxy, try `transports: ['polling', 'websocket']`; record outcome in the spec.

### Task 6: Deploy (only on Mihail's go-ahead)

- [ ] **Step 1 (Mihail):** `fly secrets set DISCORD_CLIENT_ID=… DISCORD_CLIENT_SECRET=…` (staged with `--stage` so it doesn't restart mid-game).
- [ ] **Step 2:** `fly deploy --ha=false`; check one machine; Portal URL Mapping `/` → `belot.fly.dev`.
- [ ] **Step 3:** Launch Activity in a real voice channel; website still works. README: "Play in Discord" section.
- [ ] **Step 4:** Commit + PR + merge per Mihail.
