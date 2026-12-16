export interface Box { left: number; top: number; right: number; bottom: number }
export interface Placement { left: number; top?: number; bottom?: number; width: number; maxHeight: number; side: 'above' | 'below' }

/**
 * Where a fixed-position popover goes so that it is never cut off by the screen: as wide as asked but never wider than the
 * screen, shifted left or right until it fits, and on whichever side of the button has more room (with a height limit that fits it).
 */
export function placePopover(anchor: Box, vp: { width: number; height: number }, wantWidth = 352, margin = 8, gap = 8): Placement {
  const width = Math.max(0, Math.min(wantWidth, vp.width - 2 * margin));
  const left = Math.max(margin, Math.min(anchor.left, vp.width - width - margin));
  const below = vp.height - anchor.bottom - margin - gap;
  const above = anchor.top - margin - gap;
  if (below >= Math.min(above, 320)) return { left, top: anchor.bottom + gap, width, maxHeight: Math.max(120, below), side: 'below' };
  return { left, bottom: vp.height - anchor.top + gap, width, maxHeight: Math.max(120, above), side: 'above' };
}
