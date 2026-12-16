'use client';
import { memoryBudgetRows, planMemory, presetFlags, memoryProfileOf, type FlagPreset, type HeapMode, type SoftwareType } from '@enderite/shared';
import { Input, Label } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';
import type { MessageKey } from '@/lib/i18n';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

export interface MemoryChoice { heapMode: HeapMode; heapValue: string; flagPreset: FlagPreset }

/** The heap as the API wants it: `null` for AUTO, otherwise the number (NaN when the field is empty or not a number). */
export const heapValueOf = (c: MemoryChoice): number | null => (c.heapMode === 'AUTO' ? null : c.heapValue.trim() === '' ? NaN : Number(c.heapValue));

/**
 * Memory limit → budget. By default two numbers: the server memory (heap, reserved at start) and the container limit; the other modes
 * show how the limit is divided between the heap and capped JVM areas. Uses the same planner as the API.
 */
export function MemorySettings({ software, memoryMb, value, onChange, disabled = false, idPrefix = 'mem', suggestHeapMb }: {
  software: SoftwareType; memoryMb: number; value: MemoryChoice; onChange: (v: MemoryChoice) => void; disabled?: boolean; idPrefix?: string;
  /** Pre-fills the size when the mode changes to one that needs it. */
  suggestHeapMb?: number;
}) {
  const { t } = useT();
  const profile = memoryProfileOf(software);
  const heapValue = heapValueOf(value);
  const heapInvalid = value.heapMode !== 'AUTO' && (heapValue === null || !Number.isFinite(heapValue));
  const valid = Number.isFinite(memoryMb) && memoryMb >= 256;
  const plan = valid ? planMemory(memoryMb, profile, { heap: value.heapMode === 'AUTO' || heapInvalid ? { mode: 'AUTO' } : { mode: value.heapMode, value: heapValue as number } }) : null;
  const rows = plan ? memoryBudgetRows(plan) : [];
  /** the uncapped plan's heap row says something different from the capped one */
  const rowKey = (k: string) => (plan?.uncapped && k === 'heap' ? 'heapUncapped' : k);
  const flags = presetFlags('RECOMMENDED', profile);
  return (
    <div className="space-y-3 md:col-span-3" data-testid="memory-settings">
      <div className="grid gap-4 md:grid-cols-3">
        <div><Label htmlFor={`${idPrefix}-hm`}>{t('memory-settings.memoryMode')}</Label>
          <select id={`${idPrefix}-hm`} className={SELECT} disabled={disabled} value={value.heapMode} onChange={(e) => onChange({ ...value, heapMode: e.target.value as HeapMode, heapValue: (e.target.value === 'MANUAL' || e.target.value === 'FIXED') && suggestHeapMb ? String(suggestHeapMb) : '' })}>
            <option value="MANUAL">{t('memory-settings.serverMemoryLimitRecommended')}</option>
            <option value="AUTO">{t('memory-settings.automaticBudgetCapsEvery')}</option>
            <option value="PERCENT">{t('memory-settings.budgetHeapPercentLimit')}</option>
            <option value="FIXED">{t('memory-settings.budgetFixedHeapMib')}</option>
          </select></div>
        {value.heapMode !== 'AUTO' && (
          <div><Label htmlFor={`${idPrefix}-hv`}>{value.heapMode === 'PERCENT' ? t('memory-settings.heapLimit') : value.heapMode === 'MANUAL' ? t('memory-settings.serverMemoryMib') : t('memory-settings.heapMib')}</Label>
            <Input id={`${idPrefix}-hv`} type="number" min={value.heapMode === 'PERCENT' ? 25 : 256} max={value.heapMode === 'PERCENT' ? 90 : undefined} disabled={disabled} required value={value.heapValue} onChange={(e) => onChange({ ...value, heapValue: e.target.value })} /></div>
        )}
        <label className="flex items-start gap-2 self-end text-sm md:col-span-1">
          <input type="checkbox" className="mt-1" disabled={disabled} checked={value.flagPreset === 'RECOMMENDED'} onChange={(e) => onChange({ ...value, flagPreset: e.target.checked ? 'RECOMMENDED' : 'NONE' })} />
          <span>{t('memory-settings.recommendedJvmFlags')}<span className="block text-xs text-muted">{t('memory-settings.flagsCount', { preset: profile === 'proxy' ? t('memory-settings.velocitySPublishedFlags') : t('memory-settings.aikarSFlagsPaper'), n: flags.length })}</span></span>
        </label>
      </div>
      {value.heapMode === 'MANUAL' && <p className="text-xs text-muted">{rich(t('memory-settings.serverMemoryReservedJava'), { code: (c) => <code>{c}</code>, code2: (c) => <code>{c}</code>, code3: (c) => <code>{c}</code> })}</p>}
      {!valid && <p className="text-xs text-muted">{t('memory-settings.enterMemoryLimitLeast')}</p>}
      {heapInvalid && <p role="alert" className="text-xs text-danger">{value.heapMode === 'PERCENT' ? t('memory-settings.enterPercentageBetween25') : value.heapMode === 'MANUAL' ? t('memory-settings.enterServerMemoryMib') : t('memory-settings.enterHeapSizeMib')}</p>}
      {plan?.error && !heapInvalid && <p role="alert" className="text-xs text-danger">{plan.error}</p>}
      {plan && !plan.error && (
        <div>
          <table className="w-full text-sm" aria-label={t('memory-settings.memoryBudget')}>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-border/60 last:border-0">
                  <th scope="row" className="py-1 pr-3 text-left font-normal">{t(`memory-settings.row.${rowKey(r.key)}` as MessageKey)}</th>
                  <td className="whitespace-nowrap py-1 pr-3 text-right font-mono tabular-nums" data-testid={`budget-${r.key}`}>{t('memory-settings.mib', { mb: r.mb })}</td>
                  <td className="hidden py-1 text-xs text-muted sm:table-cell">{t(`memory-settings.note.${rowKey(r.key)}` as MessageKey)}</td>
                </tr>
              ))}
              <tr><th scope="row" className="pt-1.5 pr-3 text-left font-medium">{t('memory-settings.limit')}</th><td className="whitespace-nowrap pt-1.5 pr-3 text-right font-mono font-medium tabular-nums">{t('memory-settings.mib2', { limitMb: plan.limitMb })}</td><td /></tr>
            </tbody>
          </table>
          {!plan.uncapped && <p className="mt-2 text-xs text-muted">{t('memory-settings.sizesWhatEnderiteTells')}</p>}
          {plan.warnings.map((w) => <p key={w} className="mt-1 text-xs text-warn">{w}</p>)}
        </div>
      )}
    </div>
  );
}
