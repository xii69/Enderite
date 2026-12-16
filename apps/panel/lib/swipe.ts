import type { ServerDto } from '@enderite/shared';
import { allowedPower, type PowerAction } from './servers';

/** A horizontal swipe: far enough, mostly sideways. Anything else is a scroll or a tap and must not trigger an action. */
export function swipeLeft(dx: number, dy: number, minDistance = 80): boolean {
  return dx <= -minDistance && Math.abs(dx) > Math.abs(dy) * 2;
}

/** What a swipe on a server row does: start a stopped server, stop a running one, nothing while it is busy or not allowed. */
export function swipeAction(s: ServerDto): PowerAction | null {
  const ok = allowedPower(s);
  if (ok.start) return 'start';
  if (ok.stop && s.state === 'RUNNING') return 'stop';
  return null;
}
