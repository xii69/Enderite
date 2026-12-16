import { SoftwareType, HeapSetting, MemoryPlan, memoryProfileOf, planMemory, presetFlags, FlagPreset, memoryFlags } from '@enderite/shared';
import { PROTOCOL_MEMORY } from '../nodes/daemon.client';

/** Legacy size of /tmp used by daemons older than protocol 12 (they ignore tmpMb and mount 256 MiB). */
export const LEGACY_TMP_MB = 256;

export interface MemoryInput { software: SoftwareType; memoryMb: number; heapMode: string; heapValue: number | null; flagPreset: string; jvmFlags: string[] }

export function heapSettingOf(s: Pick<MemoryInput, 'heapMode' | 'heapValue'>): HeapSetting {
  if (s.heapMode === 'MANUAL') return { mode: 'MANUAL', value: s.heapValue };
  if (s.heapMode === 'PERCENT' && s.heapValue != null) return { mode: 'PERCENT', value: s.heapValue };
  if (s.heapMode === 'FIXED' && s.heapValue != null) return { mode: 'FIXED', value: s.heapValue };
  return { mode: 'AUTO' };
}

/** The memory plan for a server on a node whose daemon speaks `daemonProtocol` (null = unknown, treated as old). */
export function planFor(s: MemoryInput, daemonProtocol: number | null): MemoryPlan {
  const profile = memoryProfileOf(s.software);
  const modern = (daemonProtocol ?? 0) >= PROTOCOL_MEMORY;
  return planMemory(s.memoryMb, profile, { heap: heapSettingOf(s), ...(modern ? {} : { tmpMb: LEGACY_TMP_MB }) });
}

/** The JVM arguments before the jar: sizes, caps, the optional preset and the administrator's own flags. */
export function jvmArgs(s: MemoryInput, plan: MemoryPlan): string[] {
  const profile = memoryProfileOf(s.software);
  const preset = presetFlags(s.flagPreset as FlagPreset, profile);
  const user = [...preset, ...s.jvmFlags];
  // Headless: no display exists in a container. Plugins that draw (maps, GUIs) still need fonts, see Spec.fonts.
  const headless = user.some((f) => f.startsWith('-Djava.awt.headless=')) ? [] : ['-Djava.awt.headless=true'];
  return [...memoryFlags(plan, user), ...headless, ...user];
}

/** Returns an error message when this memory configuration cannot work, otherwise null. */
export function memoryError(s: MemoryInput): string | null {
  const plan = planMemory(s.memoryMb, memoryProfileOf(s.software), { heap: heapSettingOf(s) });
  return plan.error ?? null;
}
