import { useEffect, useState } from 'react';
import { JoinScreen } from './components/JoinScreen.js';
import { Table } from './components/Table.js';
import { Menu } from './components/Menu.js';
import { BOT_ENABLED, DevBot } from './devBot.js';
import { bg } from './i18n/bg.js';
import { useTable } from './net.js';
import { isDiscord, startDiscord, type DiscordSession } from './discord.js';

const IN_DISCORD = isDiscord();

export function App() {
  const [session, setSession] = useState<DiscordSession | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!IN_DISCORD) return;
    let live = true;
    startDiscord().then(
      (x) => live && setSession(x),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  if (IN_DISCORD && !session) {
    return (
      <div className="app">
        <div className="card join">
          <h1>{bg.title}</h1>
          <div className="muted">{failed ? bg.discordFailed : bg.discordConnecting}</div>
        </div>
      </div>
    );
  }
  return <Game session={session} />;
}

function Game({ session }: { session: DiscordSession | null }) {
  const t = useTable(session);
  const view = t.msg?.view;
  return (
    <div className="app">
      {t.msg?.mySeat != null && <Menu onReset={t.resetTable} />}
      {view && !t.connected && <div className="toast conn">{bg.connecting}</div>}
      {t.error && <div className="toast">{t.error}</div>}
      {BOT_ENABLED && view && <DevBot view={view} act={t.act} />}
      {view ? (
        <Table msg={t.msg!} act={t.act} />
      ) : session && t.dropped ? (
        <div className="card join">
          <h1>{bg.title}</h1>
          <div className="muted">{bg.discordFailed}{t.lastError ? `: ${t.lastError}` : ''}</div>
        </div>
      ) : (
        <JoinScreen
          msg={t.msg}
          connected={t.connected}
          sit={t.sit}
          leave={t.leave}
          addBot={t.addBot}
          removeBot={t.removeBot}
          fixedName={session?.name}
        />
      )}
    </div>
  );
}
