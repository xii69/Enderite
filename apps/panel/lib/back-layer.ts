import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Going back closes the window (dialog) on top instead of leaving the page behind it. An open window has a history entry of its own
 * with the same address; the entry is taken away again when the window is closed any other way.
 */
const KEY = 'enderiteLayer';
interface Layer { id: string; close: () => void; pushed: boolean }

const stack: Layer[] = []; // the open windows, the one on top last
let leaving: Promise<void> | null = null; // the entry of a window that was just closed is being taken away
const here = () => (window.history.state as Record<string, unknown> | null)?.[KEY];
/** True on a window's own history entry: the next view takes its place, so no empty step is left behind. */
export const onWindowEntry = () => here() !== undefined;
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Resolves when the entries of windows that were just closed are gone. Anything that changes the address right after closing a window
 * has to wait for this, or the pending step back would undo it.
 */
export async function windowsSettled(): Promise<void> {
  await tick(); // the window leaves the screen first
  while (leaving) await leaving;
}

function push(layer: Layer) {
  layer.pushed = true;
  window.history.pushState({ [KEY]: layer.id }, '', window.location.href);
}

function takeAway() {
  leaving = new Promise<void>((resolve) => {
    const done = () => { window.removeEventListener('popstate', done); clearTimeout(timer); leaving = null; resolve(); };
    const timer = setTimeout(done, 1000);
    window.addEventListener('popstate', done);
  });
  window.history.back();
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('popstate', () => {
    const at = stack.findIndex((l) => l.id === here());
    for (const layer of stack.slice(at + 1).reverse()) {
      if (!layer.pushed) continue;
      layer.pushed = false;
      layer.close();
      // a window that is busy (an upload is running) stays open: it gets its entry back
      void windowsSettled().then(() => { if (stack.includes(layer) && !layer.pushed) push(layer); });
    }
  });
}

/** Makes "back" call `onClose` while the calling component's window is open. */
export function useBackLayer(onClose: () => void, open = true): void {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    if (!open) return;
    listen();
    const layer: Layer = { id: Math.random().toString(36).slice(2), close: () => close.current(), pushed: false };
    stack.push(layer);
    void windowsSettled().then(() => { if (stack.includes(layer) && !layer.pushed) push(layer); });
    return () => {
      stack.splice(stack.indexOf(layer), 1);
      if (layer.pushed && here() === layer.id) takeAway();
    };
  }, [open]);
}
