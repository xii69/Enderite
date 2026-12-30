'use client';
import { useCallback, useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ServerDto, SftpDto, SftpResultDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useDialogs } from '@/components/ui/dialogs';
import { lastLoginText, passwordProblem, sftpCommand, sftpUrl } from '@/lib/sftp';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label={label} onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined); }} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg">
      {done ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
    </button>
  );
}

function Row({ label, value, copy, testId }: { label: string; value: string; copy?: string; testId: string }) {
  const { t } = useT();
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-24 shrink-0 text-muted">{label}</span>
      <code className="min-w-0 break-all font-mono" data-testid={testId}>{value}</code>
      {copy && <CopyButton text={copy} label={t('sftp-card.copy', { label: label.toLowerCase() })} />}
    </div>
  );
}

/** The server's built-in SFTP account: turn it on, see how to connect, set the password, make it read-only. */
export function SftpCard({ server }: { server: ServerDto }) {
  const { t } = useT();
  const { canOn } = useAuth();
  const { confirm: ask } = useDialogs();
  const [info, setInfo] = useState<SftpDto | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null); // a generated password, shown once
  const [own, setOwn] = useState<{ pw: string; problem: string | null } | null>(null);
  const mayEdit = canOn(server.id, 'servers.sftp');

  const load = useCallback(() => {
    api<SftpDto>('GET', `/servers/${server.id}/sftp`).then((r) => { setInfo(r); setError(''); }, (e: Error) => setError(e.message));
  }, [server.id]);
  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<SftpResultDto | { ok: boolean }>) {
    setBusy(true); setError('');
    try {
      const r = await fn();
      if ('password' in r && r.password) setSecret(r.password);
      if ('available' in r) setInfo(r); else load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const configure = (enabled: boolean, readOnly?: boolean) => act(() => api<SftpResultDto>('PUT', `/servers/${server.id}/sftp`, { enabled, ...(readOnly === undefined ? {} : { readOnly }) }));

  if (!info) return <Card data-testid="sftp-card"><CardTitle>{t('sftp-card.sftpAccess')}</CardTitle>{error ? <ErrorText>{error}</ErrorText> : <p className="mt-2 text-sm text-muted">{t('common.loading')}</p>}</Card>;

  return (
    <Card className="mt-4 space-y-3" data-testid="sftp-card">
      <CardTitle>{t('sftp-card.sftpAccess')}</CardTitle>
      <p className="text-sm text-muted">{rich(t('sftp-card.connectFilezillaWinscpCode'), { code: (c) => <code>{c}</code> })}</p>
      <ErrorText>{error}</ErrorText>

      {!info.available && <p className="rounded-md border border-border p-3 text-sm" data-testid="sftp-unavailable">{info.unavailableReason}</p>}

      {info.available && !info.enabled && (
        <div className="flex flex-wrap items-center gap-3">
          <Button data-testid="sftp-enable" disabled={!mayEdit || busy} onClick={() => void configure(true)}>{t('sftp-card.turnSftp')}</Button>
          {info.username && <span className="text-sm text-muted">{rich(t('sftp-card.accountCodeCodeKeeps'), { code: (c) => <code>{c}</code> }, { username: info.username })}</span>}
          {!mayEdit && <span className="text-sm text-muted">{t('sftp-card.youNeedPermissionManage')}</span>}
        </div>
      )}

      {secret && info.username && (
        <div className="space-y-2 rounded-md border border-warn/40 bg-warn/10 p-3 text-sm" data-testid="sftp-secret-box">
          <p className="font-medium">{t('sftp-card.savePasswordNowShown')}</p>
          <div className="flex items-center gap-2"><code className="break-all font-mono text-base" data-testid="sftp-password-once">{secret}</code><CopyButton text={secret} label={t('sftp-card.copyPassword')} /></div>
          <Button size="sm" variant="secondary" data-testid="sftp-secret-done" onClick={() => setSecret(null)}>{t('sftp-card.iHaveSaved')}</Button>
        </div>
      )}

      {info.available && info.enabled && info.host && info.port && info.username && (
        <>
          <div className="space-y-1.5">
            <Row label={t('sftp-card.host')} value={info.host} copy={info.host} testId="sftp-host" />
            <Row label={t('sftp-card.port')} value={String(info.port)} copy={String(info.port)} testId="sftp-port" />
            <Row label={t('sftp-card.username')} value={info.username} copy={info.username} testId="sftp-username" />
            <Row label={t('sftp-card.password')} value="Set when the account was made. Use “New password” if it was lost." testId="sftp-password-note" />
            <Row label={t('sftp-card.command')} value={sftpCommand(info.host, info.port, info.username)} copy={sftpCommand(info.host, info.port, info.username)} testId="sftp-command" />
            <Row label={t('sftp-card.link')} value={sftpUrl(info.host, info.port, info.username)} copy={sftpUrl(info.host, info.port, info.username)} testId="sftp-url" />
            {info.hostKeyFingerprint && <Row label={t('sftp-card.hostKey')} value={info.hostKeyFingerprint} copy={info.hostKeyFingerprint} testId="sftp-fingerprint" />}
            <div className="flex items-center gap-2 text-sm"><span className="w-24 shrink-0 text-muted">{t('sftp-card.lastSign')}</span><span data-testid="sftp-last-login">{lastLoginText(info.lastLoginAt, info.lastLoginIp)}</span></div>
          </div>
          <div className="flex flex-wrap items-end gap-3 border-t border-border pt-3">
            <div>
              <Label htmlFor="sftp-mode">{t('sftp-card.access')}</Label>
              <select id="sftp-mode" data-testid="sftp-mode" className="h-9 rounded-md border border-border bg-surface-2 px-3 text-sm" value={info.readOnly ? 'ro' : 'rw'} disabled={!mayEdit || busy} onChange={(e) => void configure(true, e.target.value === 'ro')}>
                <option value="rw">{t('sftp-card.readWrite')}</option>
                <option value="ro">{t('sftp-card.readOnlyDownloadList')}</option>
              </select>
            </div>
            <Button variant="secondary" data-testid="sftp-new-password" disabled={!mayEdit || busy} onClick={() => void act(() => api<SftpResultDto>('POST', `/servers/${server.id}/sftp/password`, {}))}>{t('sftp-card.newPassword')}</Button>
            <Button variant="secondary" data-testid="sftp-own-password" disabled={!mayEdit || busy} onClick={() => setOwn({ pw: '', problem: null })}>{t('sftp-card.setMyOwn')}</Button>
            <Button variant="secondary" data-testid="sftp-disable" disabled={!mayEdit || busy} onClick={() => void configure(false)}>{t('sftp-card.turnOff')}</Button>
            <Button variant="danger" data-testid="sftp-remove" disabled={!mayEdit || busy} onClick={() => void (async () => {
              if (await ask({ title: t('sftp-card.removeSftpAccount'), body: t('sftp-card.anyoneUsingSignedOut'), confirm: t('sftp-card.remove'), danger: true })) await act(async () => { setSecret(null); return api<{ ok: boolean }>('DELETE', `/servers/${server.id}/sftp`); });
            })()}>{t('sftp-card.remove')}</Button>
          </div>
        </>
      )}

      {own && (
        <Modal title={t('sftp-card.setSftpPassword')} onClose={() => setOwn(null)} footer={<>
          <Button variant="secondary" onClick={() => setOwn(null)}>{t('common.cancel')}</Button>
          <Button data-testid="sftp-own-save" disabled={busy} onClick={() => {
            const problem = passwordProblem(own.pw);
            if (problem) { setOwn({ ...own, problem }); return; }
            const pw = own.pw; setOwn(null);
            void act(() => api<SftpResultDto>('POST', `/servers/${server.id}/sftp/password`, { password: pw }));
          }}>{t('sftp-card.savePassword')}</Button></>}>
          <Label htmlFor="sftp-own-pw">{t('sftp-card.newPassword12Characters')}</Label>
          <Input id="sftp-own-pw" data-testid="sftp-own-input" type="password" autoComplete="new-password" value={own.pw} onChange={(e) => setOwn({ pw: e.target.value, problem: null })} />
          <ErrorText>{own.problem}</ErrorText>
          <p className="text-xs text-muted">{t('sftp-card.panelKeepsOnlySalted')}</p>
        </Modal>
      )}
    </Card>
  );
}
