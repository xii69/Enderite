'use client';
import { useState } from 'react';
import { CATEGORY_ICONS, categoryIcon, type Category, type IconChoice } from '@enderite/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { IconDialog, IconTile } from '@/components/icons';
import { categoryOf, NAV, navKey } from '@/components/shell';
import { useAppearance, useT } from '@/components/appearance-provider';
import { useAuth } from '@/components/auth-provider';

/** The icon and colour of every page in the menu. The choices follow the account. */
export function CategoryIconsCard() {
  const { t } = useT();
  const { can } = useAuth();
  const { account, saveMine } = useAppearance();
  const [editing, setEditing] = useState<{ category: Category; name: string } | null>(null);
  const [error, setError] = useState('');
  const mine = account?.categoryIcons ?? {};
  const save = (category: Category, v: IconChoice) => saveMine({ categoryIcons: { ...mine, [category]: v } });
  async function reset() { setError(''); try { await saveMine({ categoryIcons: {} }); } catch (e) { setError((e as Error).message); } }
  // the dialog stays outside the card: a card is a layer of its own, and the next one would cover the dialog
  return (<>
    <Card data-testid="category-icons-card">
      <h2 className="font-medium">{t('icons.title')}</h2>
      <p className="mb-4 mt-0.5 text-sm text-muted">{t('icons.hint')}</p>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {NAV.filter((n) => !n.any || can(...n.any)).map(({ href }) => {
          const category = categoryOf(href), name = t(navKey(href));
          return (
            <li key={href}><button type="button" onClick={() => setEditing({ category, name })} aria-label={t('icons.change', { name })}
              className="flex w-full min-w-0 items-center gap-2.5 rounded-md border border-border px-2.5 py-2 text-sm hover:bg-surface-2">
              <IconTile value={categoryIcon(category, mine)} /><span className="truncate">{name}</span></button></li>
          );
        })}
      </ul>
      {Object.keys(mine).length > 0 && <Button size="sm" variant="secondary" className="mt-4" onClick={() => void reset()}>{t('icons.resetAll')}</Button>}
      <ErrorText>{error}</ErrorText>
    </Card>
    {editing && <IconDialog title={t('icons.dialogTitle', { name: editing.name })} value={mine[editing.category] ?? {}} auto={CATEGORY_ICONS[editing.category]} onSave={(v) => save(editing.category, v)} onClose={() => setEditing(null)} />}
  </>);
}
