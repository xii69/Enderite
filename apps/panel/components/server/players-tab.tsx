'use client';
import { useAuth } from '@/components/auth-provider';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';
import type { MessageKey } from '@/lib/i18n';

interface Entry { name: string; uuid: string | null; detail: string | null }
interface Lists { running: boolean; lists: Record<string, { entries: Entry[]; error: string | null }> }
const SECTIONS: Array<{ key: string; title: MessageKey; hint: MessageKey; placeholder: MessageKey }> = [
  { key: 'whitelist', title: 'players-tab.whitelist', hint: 'players-tab.onlyThesePlayersJoin', placeholder: 'players-tab.playerName' },
  { key: 'ops', title: 'players-tab.operators', hint: 'players-tab.playersPermissionRunAdministrative', placeholder: 'players-tab.playerName' },
  { key: 'bans', title: 'players-tab.bannedPlayers', hint: 'players-tab.playersWhoCannotJoin', placeholder: 'players-tab.playerName' },
  { key: 'banned-ips', title: 'players-tab.bannedAddresses', hint: 'players-tab.ipAddressesCannotJoin', placeholder: 'players-tab.ipAddress' },
];

/** The four player lists, read from the server folder. Adding goes through the running server, which looks names up itself. */
export function PlayersTab({ server }: { server: ServerDto }) {
  const { t } = useT();
  const { canOn } = useAuth();
  const mayChange = canOn(server.id, 'servers.players');
  const [data, setData] = useState<Lists | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [name, setName] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  const load = useCallback(() => api<Lists>('GET', `/servers/${server.id}/players`).then((d) => { setData(d); setError(''); }, (e: Error) => setError(e.message)), [server.id]);
  useEffect(() => { void load(); }, [load, server.state]);

  async function change(list: string, action: 'add' | 'remove', value: string) {
    setBusy(`${list}:${action}:${value}`); setError(''); setNote('');
    try {
      const r = await api<{ via: 'command' | 'file' }>('POST', `/servers/${server.id}/players/${list}${action === 'remove' ? '/remove' : ''}`, { name: value });
      setNote(r.via === 'command' ? t('players-tab.sentServerListUpdates') : t('players-tab.removedFromFile'));
      if (action === 'add') setName((n) => ({ ...n, [list]: '' }));
      await new Promise((res) => setTimeout(res, r.via === 'command' ? 700 : 0));
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  if (!data) return <p className="text-sm text-muted">{error || t('common.loading')}</p>;
  const running = server.state === 'RUNNING';
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted">{t('players-tab.theseListsReadFrom')} {running ? t('players-tab.changesMadeThroughRunning') : t('players-tab.serverStoppedEntriesRemoved')}</p>
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-sm text-ok">{note}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        {SECTIONS.map((sec) => {
          const l = data.lists[sec.key];
          const value = name[sec.key] ?? '';
          return (
            <Card key={sec.key} className="space-y-3" data-testid={`players-${sec.key}`}>
              <div><CardTitle>{t(sec.title)}</CardTitle><p className="mt-1 text-xs text-muted">{t(sec.hint)}</p></div>
              {l?.error && <ErrorText>{l.error}</ErrorText>}
              {l && !l.error && l.entries.length === 0 && <p className="text-sm text-muted">{t('players-tab.nobodyList')}</p>}
              <ul className="divide-y divide-border">
                {(l?.entries ?? []).map((e) => (
                  <li key={e.name} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                    <span className="min-w-0"><span className="font-mono">{e.name}</span>{e.detail && <span className="ml-2 text-xs text-muted">{e.detail}</span>}</span>
                    {mayChange && <Button size="icon" variant="ghost" aria-label={t('players-tab.removeFrom', { name: e.name, title: t(sec.title) })} disabled={busy !== '' || !['OFFLINE', 'CRASHED', 'ERROR', 'RUNNING'].includes(server.state)} onClick={() => void change(sec.key, 'remove', e.name)}><Trash2 size={14} aria-hidden /></Button>}
                  </li>
                ))}
              </ul>
              {mayChange && <form className="flex gap-2" onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (value.trim()) void change(sec.key, 'add', value.trim()); }}>
                <Input aria-label={t('players-tab.add', { title: t(sec.title) })} placeholder={running ? t(sec.placeholder) : t('players-tab.startServerAdd')} value={value} disabled={!running || busy !== ''} onChange={(e) => setName((n) => ({ ...n, [sec.key]: e.target.value }))} maxLength={64} />
                <Button type="submit" variant="secondary" disabled={!running || busy !== '' || !value.trim()}>{t('players-tab.add2')}</Button>
              </form>}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
