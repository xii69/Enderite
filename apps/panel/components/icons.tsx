'use client';
import { useState } from 'react';
import {
  Bed, Bell, BellRing, Boxes, Brush, Castle, Check, Cloud, Coffee, Copy, Crown, Database, FlaskConical, Flame, Gamepad2, Gem, Ghost, Globe, HardDrive, HeartPulse, House, KeyRound,
  Layers, LayoutDashboard, Map as MapIcon, Moon, Mountain, Network, Pickaxe, Pipette, Rocket, ScrollText, Server, Settings, Shield, Skull, Snowflake, Star, Swords, TreePine, Trophy, Users,
  Wrench, Zap, type LucideIcon,
} from 'lucide-react';
import { autoServerIcon, categoryIcon, ICON_COLORS, ICON_NAMES, isThemeIconColor, serverIcon, type Category, type IconChoice, type IconName, type ResolvedIcon, type ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useAppearance, useT } from '@/components/appearance-provider';

const GLYPHS: Record<IconName, LucideIcon> = {
  dashboard: LayoutDashboard, boxes: Boxes, copy: Copy, server: Server, disk: HardDrive, coffee: Coffee, network: Network, database: Database, layers: Layers, bellRing: BellRing, bell: Bell,
  users: Users, scroll: ScrollText, heartbeat: HeartPulse, gear: Settings, house: House, pickaxe: Pickaxe, swords: Swords, shield: Shield, crown: Crown, gem: Gem, castle: Castle,
  mountain: Mountain, tree: TreePine, flame: Flame, snowflake: Snowflake, cloud: Cloud, moon: Moon, star: Star, rocket: Rocket, gamepad: Gamepad2, trophy: Trophy, skull: Skull, ghost: Ghost,
  bed: Bed, brush: Brush, map: MapIcon, key: KeyRound, wrench: Wrench, flask: FlaskConical, globe: Globe, zap: Zap,
};

/** A named colour takes its shade from the theme (globals.css); anything else is a fixed "#rrggbb". */
const cssColor = (color: string) => (isThemeIconColor(color) ? `var(--icon-${color})` : color);

export function Glyph({ value, size = 16, className }: { value: ResolvedIcon; size?: number; className?: string }) {
  const I = GLYPHS[value.icon];
  return <I size={size} aria-hidden className={cn('shrink-0', className)} style={{ color: cssColor(value.color) }} />;
}

/** The icon on a soft square of its own colour. */
export function IconTile({ value, size = 'md' }: { value: ResolvedIcon; size?: 'sm' | 'md' | 'lg' }) {
  const [box, px] = size === 'sm' ? ['h-6 w-6 rounded-md', 14] as const : size === 'md' ? ['h-8 w-8 rounded-lg', 17] as const : ['h-10 w-10 rounded-lg', 21] as const;
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center', box)} style={{ backgroundColor: `color-mix(in srgb, ${cssColor(value.color)} 15%, transparent)` }}>
      <Glyph value={value} size={px} />
    </span>
  );
}

/** The icon of a sidebar category as the signed-in administrator set it. */
export function CategoryGlyph({ category, size }: { category: Category; size?: number }) {
  const { account } = useAppearance();
  return <Glyph value={categoryIcon(category, account?.categoryIcons)} size={size} />;
}

export const ServerIcon = ({ server, size }: { server: ServerDto; size?: 'sm' | 'md' | 'lg' }) => <IconTile value={serverIcon(server)} size={size} />;

/** Choose an icon and a colour. "Automatic" gives either of them back to the panel. */
export function IconDialog({ title, value, auto, onSave, onClose }: { title: string; value: IconChoice; auto: ResolvedIcon; onSave: (v: IconChoice) => Promise<void>; onClose: () => void }) {
  const { t } = useT();
  const [icon, setIcon] = useState<IconName | null>(value.icon ?? null);
  const [color, setColor] = useState<string | null>(value.color ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown: ResolvedIcon = { icon: icon ?? auto.icon, color: color ?? auto.color };
  const custom = color !== null && !isThemeIconColor(color);
  async function save() {
    setBusy(true); setError('');
    try { await onSave({ icon, color }); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  const chip = (on: boolean) => cn('rounded-md border px-2.5 py-1 text-xs', on ? 'border-accent bg-accent/10 text-fg' : 'border-border text-muted hover:bg-surface-2');
  return (
    <Modal wide title={title} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button><Button onClick={() => void save()} disabled={busy}>{t('common.save')}</Button></>}>
      <div className="flex justify-center py-1" data-testid="icon-preview"><IconTile value={shown} size="lg" /></div>
      <div role="group" aria-label={t('icons.color')} className="space-y-2">
        <div className="flex items-center justify-between"><span className="text-sm font-medium">{t('icons.color')}</span>
          <button type="button" data-autofocus aria-pressed={color === null} onClick={() => setColor(null)} className={chip(color === null)}>{t('icons.auto')}</button></div>
        <div className="flex flex-wrap gap-2">
          {ICON_COLORS.map((c) => (
            <button key={c} type="button" aria-pressed={color === c} aria-label={t(`icons.color.${c}`)} title={t(`icons.color.${c}`)} onClick={() => setColor(c)}
              className={cn('grid h-8 w-8 place-items-center rounded-full border-2 pointer-coarse:w-11', color === c ? 'border-fg' : 'border-transparent')} style={{ backgroundColor: cssColor(c) }}>
              {color === c && <Check size={15} aria-hidden className="text-bg" />}
            </button>
          ))}
          <label title={t('icons.custom')} className={cn('relative grid h-8 w-8 cursor-pointer place-items-center rounded-full border-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent pointer-coarse:h-11 pointer-coarse:w-11', custom ? 'border-fg' : 'border-border')} style={custom ? { backgroundColor: color } : undefined}>
            <Pipette size={14} aria-hidden className={custom ? 'text-bg' : 'text-muted'} />
            <input type="color" aria-label={t('icons.custom')} value={custom ? color : '#3b82f6'} onChange={(e) => setColor(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
          </label>
        </div>
        <p className="text-xs text-muted">{t('icons.colorNote')}</p>
      </div>
      <div role="group" aria-label={t('icons.icon')} className="space-y-2">
        <div className="flex items-center justify-between"><span className="text-sm font-medium">{t('icons.icon')}</span>
          <button type="button" aria-pressed={icon === null} onClick={() => setIcon(null)} className={chip(icon === null)}>{t('icons.auto')}</button></div>
        <div className="grid grid-cols-7 gap-1 sm:grid-cols-11">
          {ICON_NAMES.map((n) => (
            <button key={n} type="button" aria-pressed={icon === n} aria-label={t(`icons.name.${n}`)} title={t(`icons.name.${n}`)} onClick={() => setIcon(n)}
              className={cn('grid h-9 place-items-center rounded-md border', icon === n ? 'border-accent bg-accent/10' : 'border-transparent hover:bg-surface-2')}>
              <Glyph value={{ icon: n, color: shown.color }} size={18} />
            </button>
          ))}
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}

/** The server's icon in its Settings. It belongs to the server, so every administrator sees the same one. */
export function ServerIconCard({ s, reload }: { s: ServerDto; reload: () => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  async function save(v: IconChoice) { await api('PATCH', `/servers/${s.id}`, { icon: v.icon ?? null, iconColor: v.color ?? null }); reload(); }
  // the dialog stays outside the card: a card is a layer of its own, and the next one would cover the dialog
  return (<>
    <Card className="space-y-3" data-testid="server-icon-card"><CardTitle>{t('icons.serverTitle')}</CardTitle>
      <p className="text-xs text-muted">{t('icons.serverHint')}</p>
      <div className="flex items-center gap-3"><ServerIcon server={s} size="lg" /><Button variant="secondary" size="sm" onClick={() => setOpen(true)}>{t('icons.changeServer')}</Button></div>
    </Card>
    {open && <IconDialog title={t('icons.dialogTitle', { name: s.name })} value={{ icon: s.icon as IconName | null, color: s.iconColor }} auto={autoServerIcon(s)} onSave={save} onClose={() => setOpen(false)} />}
  </>);
}
