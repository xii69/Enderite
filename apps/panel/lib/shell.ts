import { tr } from '@/lib/i18n';

/** Helpers of the Java app "Shell" tab: one command at a time, run in the server folder. */

export interface ShellJob { status: 'running' | 'succeeded' | 'failed'; output: string[]; exitCode: number | null; timedOut: boolean; truncated: boolean; error: string | null }
export interface ShellRun { id: number; command: string; workdir: string; job: ShellJob }

/** Server states in which the API accepts a command (the files are not being replaced or installed). */
export const SHELL_STATES = ['OFFLINE', 'CRASHED', 'ERROR', 'RUNNING'];
export const shellAllowed = (state: string) => SHELL_STATES.includes(state);
export const MAX_RUNS = 20;

/** The one-line result under a command's output. */
export function shellVerdict(j: ShellJob): { text: string; ok: boolean } {
  if (j.status === 'running') return { text: tr('shell-lib.running'), ok: true };
  if (j.timedOut) return { text: tr('shell-lib.stoppedTimeLimitWas'), ok: false };
  if (j.error) return { text: j.error, ok: false };
  if (j.exitCode === 0) return { text: tr('shell-lib.finishedExitCode0'), ok: true };
  return { text: tr('shell-lib.exitedCode', { value: j.exitCode ?? '?' }), ok: false };
}

/** Newest first, bounded so a long session does not grow without limit. */
export const addRun = (runs: ShellRun[], r: ShellRun): ShellRun[] => [r, ...runs].slice(0, MAX_RUNS);
export const updateRun = (runs: ShellRun[], id: number, job: ShellJob): ShellRun[] => runs.map((r) => (r.id === id ? { ...r, job } : r));

/** An empty folder field means the server folder. Returns an error text, or null when the value is usable. */
export function validWorkdir(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  if (t.startsWith('/') || t.includes('\\')) return tr('shell-lib.useFolderInsideServer');
  if (t.split('/').some((p) => p === '..')) return tr('shell-lib.folderMustStayInside');
  return null;
}
