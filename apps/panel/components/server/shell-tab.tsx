'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { addRun, shellAllowed, shellVerdict, updateRun, validWorkdir, type ShellJob, type ShellRun } from '@/lib/shell';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run one command at a time in the folder of a Java app, in a sandbox container. Works while the server is stopped. */
export function ShellTab({ server }: { server: ServerDto }) {
  const { t } = useT();
  const [command, setCommand] = useState('');
  const [workdir, setWorkdir] = useState('');
  const [timeout, setTimeoutSec] = useState('60');
  const [runs, setRuns] = useState<ShellRun[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const next = useRef(1);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const allowed = shellAllowed(server.state);
  const folderError = validWorkdir(workdir);
  const secs = Number(timeout);
  const timeError = Number.isInteger(secs) && secs >= 1 && secs <= 600 ? null : t('shell-tab.between1600Seconds');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!command.trim() || folderError || timeError || busy) return;
    setBusy(true); setError('');
    const id = next.current++;
    const wd = workdir.trim();
    try {
      const { jobId } = await api<{ jobId: string }>('POST', `/servers/${server.id}/shell`, { command, ...(wd ? { workdir: wd } : {}), timeoutSec: secs });
      setRuns((r) => addRun(r, { id, command, workdir: wd, job: { status: 'running', output: [], exitCode: null, timedOut: false, truncated: false, error: null } }));
      for (;;) {
        await sleep(400);
        const j = await api<ShellJob>('GET', `/servers/${server.id}/shell/jobs/${jobId}`);
        if (!alive.current) return;
        setRuns((r) => updateRun(r, id, j));
        if (j.status !== 'running') break;
      }
      setCommand('');
    } catch (err) { setError((err as Error).message); } finally { if (alive.current) setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>{t('shell-tab.shell')}</CardTitle>
        <p className="mb-3 text-sm text-muted">{t('shell-tab.runOneCommandTime')}</p>
        <form onSubmit={submit} className="space-y-3">
          <div>
            <Label htmlFor="shell-cmd">{t('shell-tab.command')}</Label>
            <Input id="shell-cmd" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="ls -la" disabled={!allowed || busy} className="font-mono" autoComplete="off" spellCheck={false} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="shell-dir">{t('shell-tab.folderOptional')}</Label>
              <Input id="shell-dir" value={workdir} onChange={(e) => setWorkdir(e.target.value)} placeholder={t('shell-tab.serverFolder')} disabled={!allowed || busy} className="font-mono" />
              {folderError && <ErrorText>{folderError}</ErrorText>}
            </div>
            <div>
              <Label htmlFor="shell-timeout">{t('shell-tab.timeLimitSeconds')}</Label>
              <Input id="shell-timeout" inputMode="numeric" value={timeout} onChange={(e) => setTimeoutSec(e.target.value)} disabled={!allowed || busy} />
              {timeError && <ErrorText>{timeError}</ErrorText>}
            </div>
          </div>
          {!allowed && <p className="text-sm text-warn">{t('shell-tab.commandsCannotRunWhile', { state: server.state.toLowerCase() })}</p>}
          {server.state === 'RUNNING' && <p className="text-sm text-muted">{t('shell-tab.appRunningChangesYou')}</p>}
          {error && <ErrorText>{error}</ErrorText>}
          <Button type="submit" disabled={!allowed || busy || !command.trim() || !!folderError || !!timeError}>{busy ? t('shell-tab.running') : t('shell-tab.run')}</Button>
        </form>
      </Card>
      {runs.map((r) => {
        const v = shellVerdict(r.job);
        return (
          <Card key={r.id} data-testid="shell-run">
            <div className="mb-2 font-mono text-sm"><span className="text-muted">{r.workdir ? `${r.workdir} $` : '$'}</span> {r.command}</div>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 p-3 font-mono text-xs" data-testid="shell-output">{r.job.output.join('\n') || (r.job.status === 'running' ? '' : t('shell-tab.noOutput'))}</pre>
            {r.job.truncated && <p className="mt-1 text-xs text-warn">{t('shell-tab.outputWasCutOnly')}</p>}
            <p className={cn('mt-2 text-sm', v.ok ? 'text-muted' : 'text-danger')}>{v.text}</p>
          </Card>
        );
      })}
    </div>
  );
}
