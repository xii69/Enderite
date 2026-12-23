'use client';
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { tr } from '@/lib/i18n';
import { windowsSettled } from '@/lib/back-layer';
import { Input } from '@/components/ui/input';
import { CancelButton, Modal } from '@/components/ui/modal';

export interface ConfirmOptions { title: string; body?: React.ReactNode; confirm?: string; danger?: boolean }
export interface PromptOptions { title: string; body?: React.ReactNode; label: string; initial?: string; confirm?: string; danger?: boolean }

interface Dialogs {
  /** Resolves true when the administrator confirms, false on Cancel, Esc or a click outside. */
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  /** Resolves the typed text, or null when cancelled. */
  prompt: (o: PromptOptions) => Promise<string | null>;
}

const Ctx = createContext<Dialogs | null>(null);

type Open = { k: 'confirm'; o: ConfirmOptions; done: (v: boolean) => void } | { k: 'prompt'; o: PromptOptions; done: (v: string | null) => void };

/** The panel's own replacement for window.confirm and window.prompt: styled, keyboard-friendly, and testable. */
export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const pending = useRef<Open | null>(null);
  const show = useCallback((d: Open) => { const old = pending.current; if (old) { if (old.k === 'confirm') old.done(false); else old.done(null); } pending.current = d; setOpen(d); }, []);
  const api = useMemo<Dialogs>(() => ({
    confirm: (o) => new Promise<boolean>((done) => show({ k: 'confirm', o, done })),
    prompt: (o) => new Promise<string | null>((done) => show({ k: 'prompt', o, done })),
  }), [show]);
  // the answer is given once the dialog and its history entry are gone, because what follows may go to another page
  const finish = (answer: () => void) => { pending.current = null; setOpen(null); void windowsSettled().then(answer); };
  return (
    <Ctx.Provider value={api}>
      {children}
      {open?.k === 'confirm' && (
        <Modal title={open.o.title} onClose={() => finish(() => open.done(false))}
          footer={<><CancelButton onClick={() => finish(() => open.done(false))} /><Button variant={open.o.danger ? 'danger' : 'primary'} data-autofocus data-testid="confirm-ok" onClick={() => finish(() => open.done(true))}>{open.o.confirm ?? tr('ui-lib.continue')}</Button></>}>
          <div data-testid="confirm-dialog">{open.o.body}</div>
        </Modal>
      )}
      {open?.k === 'prompt' && <PromptModal o={open.o} done={(v) => finish(() => open.done(v))} />}
    </Ctx.Provider>
  );
}

function PromptModal({ o, done }: { o: PromptOptions; done: (v: string | null) => void }) {
  const [v, setV] = useState(o.initial ?? '');
  return (
    <Modal title={o.title} onClose={() => done(null)} footer={<><CancelButton onClick={() => done(null)} /><Button variant={o.danger ? 'danger' : 'primary'} data-testid="prompt-ok" onClick={() => done(v)}>{o.confirm ?? 'OK'}</Button></>}>
      {o.body && <div>{o.body}</div>}
      <form onSubmit={(e) => { e.preventDefault(); done(v); }}>
        <label className="mb-1 block text-xs text-muted" htmlFor="prompt-input">{o.label}</label>
        <Input id="prompt-input" value={v} onChange={(e) => setV(e.target.value)} autoComplete="off" data-testid="prompt-input" />
      </form>
    </Modal>
  );
}

export function useDialogs(): Dialogs {
  const d = useContext(Ctx);
  if (!d) throw new Error('useDialogs must be used inside DialogProvider');
  return d;
}
