export interface KeyboardProbe { innerHeight: number; vvHeight: number; vvTop: number; maxInnerHeight: number; textFocused: boolean; coarse: boolean }

/**
 * Whether the on-screen keyboard is open. Chrome shrinks only the visual viewport (the page is covered); Firefox on Android shrinks
 * the page itself. Either way, bars fixed to the bottom of the screen should step aside while the person is typing.
 */
export function keyboardOpen(p: KeyboardProbe): boolean {
  if (!p.coarse || !p.textFocused) return false;
  const covered = p.innerHeight - p.vvHeight - p.vvTop;
  const shrunk = p.maxInnerHeight - p.innerHeight;
  return covered > 80 || shrunk > 120;
}
