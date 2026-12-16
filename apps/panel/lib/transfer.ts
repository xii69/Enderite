import { tr } from '@/lib/i18n';

/** Pure helpers for the "move to another node" card. */
export interface TransferStatusView {
  state: 'running' | 'succeeded' | 'failed';
  step: string;
  percent: number | null;
  fromNode: string; toNode: string;
  bytes?: number; error?: string; notes: string[];
}

const ORDER = ['checking', 'archiving', 'downloading', 'preparing', 'uploading', 'restoring', 'starting-container', 'switching', 'cleaning-up', 'done'] as const;

/** Overall progress 0-100 across the steps (each step counts equally; the step's own percent refines it). */
export function overallPercent(t: Pick<TransferStatusView, 'state' | 'step' | 'percent'>): number {
  if (t.state === 'succeeded') return 100;
  const i = Math.max(0, ORDER.indexOf(t.step as (typeof ORDER)[number]));
  const within = t.percent === null ? 0 : Math.min(100, Math.max(0, t.percent)) / 100;
  return Math.min(99, Math.round(((i + within) / (ORDER.length - 1)) * 100));
}

/** Why the Move button is disabled, or null when the move can be started. */
export function moveBlocker(opts: { stopped: boolean; sourceOnline: boolean; targets: number; running: boolean }): string | null {
  if (opts.running) return tr('transfer-card.moveAlreadyProgress');
  if (!opts.stopped) return tr('transfer-card.stopServerFirst');
  if (!opts.sourceOnline) return tr('transfer-card.currentNodeReachable');
  if (opts.targets === 0) return tr('transfer-card.noOtherOnlineNode');
  return null;
}
