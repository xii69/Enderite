'use client';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { SHORTCUT_GROUPS } from '@/lib/shortcuts';
import { useT } from '@/components/appearance-provider';

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  return (
    <Modal title={t('shortcuts.keyboardShortcuts')} onClose={onClose} wide footer={<Button variant="secondary" onClick={onClose}>{t('shortcuts.close')}</Button>}>
      <div data-testid="shortcuts" className="space-y-4">
        {SHORTCUT_GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted">{g.title}</h3>
            <dl className="mt-1 divide-y divide-border">
              {g.items.map((i) => (
                <div key={i.what} className="flex items-start justify-between gap-3 py-1.5">
                  <dt className="text-sm">{i.what}</dt>
                  <dd className="flex shrink-0 flex-wrap justify-end gap-x-2 gap-y-1">
                    {i.keys.map((combo, n) => (
                      <span key={n} className="flex items-center gap-1">
                        {combo.map((k, m) => k === 'then' ? <span key={m} className="text-xs text-muted">{t('shortcuts.then')}</span> : <kbd key={m} className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px]">{k}</kbd>)}
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="text-xs text-muted">{t('shortcuts.lettersOnlyNotTyping')}</p>
      </div>
    </Modal>
  );
}
