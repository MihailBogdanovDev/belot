import { useEffect, useState } from 'react';
import { JoinScreen } from './components/JoinScreen.js';
import { Table } from './components/Table.js';
import { Menu } from './components/Menu.js';
import { BOT_ENABLED, DevBot } from './devBot.js';
import { bg } from './i18n/bg.js';
import { useTable } from './net.js';
import { isDiscord, resetDiscord, startDiscord, type DiscordSession } from './discord.js';

const IN_DISCORD = isDiscord();

export function App() {
  const [session, setSession] = useState<DiscordSession | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    resetDiscord();
    setSession(null);
    setFailed(false);
    setAttempt((n) => n + 1);
  };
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
  }, [attempt]);
  if (IN_DISCORD && !session) {
    return (
      <div className="app">
        <div className="card join">
          <h1>{bg.title}</h1>
          <div className="muted">{failed ? bg.discordFailed : bg.discordConnecting}</div>
          {failed && <button onClick={retry}>{bg.retry}</button>}
        </div>
      </div>
    );
  }
  return <Game session={session} onRetry={retry} />;
}

function Game({ session, onRetry }: { session: DiscordSession | null; onRetry(): void }) {
  const t = useTable(session);
  const view = t.msg?.view;
  const dropped = !!session && t.dropped;
  return (
    <div className="app">
      {t.msg?.mySeat != null && <Menu onReset={t.resetTable} />}
      {view && !t.connected && !dropped && <div className="toast conn">{bg.connecting}</div>}
      {t.error && <div className="toast">{t.error}</div>}
      {BOT_ENABLED && view && <DevBot view={view} act={t.act} />}
      {view ? (
        <Table msg={t.msg!} act={t.act} />
      ) : dropped ? null : (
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
      {dropped && (
        <div className="modal-backdrop">
          <div className="card modal">
            <h1>{bg.title}</h1>
            <div className="muted">
              {bg.discordFailed}
              {t.lastError ? `: ${t.lastError}` : ''}
            </div>
            <button onClick={onRetry}>{bg.retry}</button>
          </div>
        </div>
      )}
    </div>
  );
}
