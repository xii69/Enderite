import type { SoftwareType } from './index';

/**
 * The memory budget of a Java server container.
 *
 * The container's memory limit is a hard wall: the Linux kernel kills the process when it is reached. The Java heap is only
 * part of what the process uses; metaspace (class data), the JIT code cache, direct (Netty/NIO) buffers, thread stacks,
 * garbage-collector bookkeeping and the /tmp memory disk all count against the same limit. Enderite therefore bounds every
 * one of those regions with an explicit JVM cap and gives the heap whatever is left, so the worst case adds up to the limit
 * instead of hoping that a percentage is enough. This file is the single source of the numbers: the API builds the start
 * command from it and the panel shows the same budget. Keep it free of dependencies.
 */
export type MemoryProfile = 'proxy' | 'server' | 'modded';
/**
 * MANUAL: the administrator sets two numbers, the server memory (`-Xms` = `-Xmx`, `value`) and the container limit. Nothing else
 * is capped (no metaspace, direct-memory or code-cache limit): everything that is not the heap simply lives in the rest of the
 * container limit. AUTO, PERCENT and FIXED are the older "budget" modes that cap every area so the total adds up to the limit.
 */
export type HeapMode = 'MANUAL' | 'AUTO' | 'PERCENT' | 'FIXED';
export type FlagPreset = 'NONE' | 'RECOMMENDED';
export interface HeapSetting { mode: HeapMode; value?: number | null }

export const MIN_HEAP_MB = 256;
export const MIN_HEAP_PERCENT = 25;
export const MAX_HEAP_PERCENT = 90;
/** Garbage-collector structures (remembered sets, card tables) grow with the heap. */
const GC_FRACTION = 0.08;

export function memoryProfileOf(software: SoftwareType): MemoryProfile {
  if (software === 'VELOCITY') return 'proxy';
  if (software === 'FABRIC' || software === 'FORGE' || software === 'NEOFORGE') return 'modded';
  return 'server';
}

/** Caps at the reference limit; they shrink (never below FLOOR) for smaller limits. A proxy keeps plugin pools and Netty buffers, a modded server far more class data. */
const BASE: Record<MemoryProfile, { ref: number; metaspace: number; direct: number; codeCache: number; stacks: number; tmp: number }> = {
  proxy: { ref: 2048, metaspace: 160, direct: 128, codeCache: 96, stacks: 48, tmp: 64 },
  server: { ref: 4096, metaspace: 320, direct: 192, codeCache: 128, stacks: 64, tmp: 64 },
  modded: { ref: 8192, metaspace: 512, direct: 256, codeCache: 192, stacks: 96, tmp: 128 },
};
/** Never lower than this, however small the limit: a cap that is too low turns into an OutOfMemoryError (metaspace) or a slow server (code cache), which is worse than a smaller heap. */
const FLOORS: Record<MemoryProfile, Caps> = {
  proxy: { metaspace: 128, direct: 64, codeCache: 64, stacks: 24 },
  server: { metaspace: 192, direct: 64, codeCache: 64, stacks: 32 },
  modded: { metaspace: 256, direct: 96, codeCache: 96, stacks: 48 },
};
type Caps = { metaspace: number; direct: number; codeCache: number; stacks: number };
const sum = (c: Caps) => c.metaspace + c.direct + c.codeCache + c.stacks;
const floorTo = (n: number, step: number) => Math.floor(n / step) * step;

export interface MemoryPlan {
  limitMb: number;
  profile: MemoryProfile;
  heapMb: number;
  metaspaceMb: number;
  directMb: number;
  codeCacheMb: number;
  stacksMb: number;
  gcMb: number;
  tmpMb: number;
  safetyMb: number;
  /** Everything that is not the heap: caps + GC + /tmp + safety. */
  reserveMb: number;
  /** The heap Enderite recommends for this limit, whatever the setting says. */
  autoHeapMb: number;
  mode: HeapMode;
  /** MANUAL mode: no JVM area other than the heap is capped; `metaspaceMb`, `directMb`, `codeCacheMb`, `stacksMb` and `gcMb` are 0 and `reserveMb` is the whole rest of the limit. */
  uncapped: boolean;
  /** The limit is too small to hold the caps and a useful heap at once; the server may be killed for memory. */
  tight: boolean;
  warnings: string[];
  /** Set when the heap setting cannot work with this limit; the API refuses it. */
  error?: string;
}

export function defaultTmpMb(limitMb: number, profile: MemoryProfile): number {
  return Math.min(BASE[profile].tmp, Math.max(32, Math.floor(limitMb * 0.12)));
}
const safetyFor = (limitMb: number) => Math.max(64, Math.round(limitMb * 0.025));

function capsFor(limitMb: number, profile: MemoryProfile): Caps {
  const b = BASE[profile], fl = FLOORS[profile];
  const scale = Math.min(1, Math.max(0.5, limitMb / b.ref));
  const f = (v: number, floor: number) => Math.max(floor, floorTo(v * scale, 8));
  return { metaspace: f(b.metaspace, fl.metaspace), direct: f(b.direct, fl.direct), codeCache: f(b.codeCache, fl.codeCache), stacks: f(b.stacks, fl.stacks) };
}

export function planMemory(limitMb: number, profile: MemoryProfile, opts: { heap?: HeapSetting; tmpMb?: number } = {}): MemoryPlan {
  const limit = Math.floor(limitMb);
  const tmp = opts.tmpMb ?? defaultTmpMb(limit, profile);
  const safety = safetyFor(limit);
  const fixed = tmp + safety;
  const caps0 = capsFor(limit, profile);
  const floors = FLOORS[profile];
  const floorSum = sum(floors);
  const minHeap = Math.max(MIN_HEAP_MB, Math.ceil(limit * 0.35));

  const autoRaw = floorTo((limit - fixed - sum(caps0)) / (1 + GC_FRACTION), 16);
  const autoHeap = Math.max(minHeap, autoRaw);
  const warnings: string[] = [];
  let error: string | undefined;

  const setting = opts.heap ?? { mode: 'AUTO' as const };
  if (setting.mode === 'MANUAL') return planManual(limit, profile, tmp, autoHeap, Number(setting.value));
  let heap = autoHeap;
  if (setting.mode === 'PERCENT') {
    const p = Number(setting.value);
    if (!Number.isInteger(p) || p < MIN_HEAP_PERCENT || p > MAX_HEAP_PERCENT) error = `The heap percentage must be a whole number from ${MIN_HEAP_PERCENT} to ${MAX_HEAP_PERCENT}`;
    else heap = floorTo((limit * p) / 100, 16);
  } else if (setting.mode === 'FIXED') {
    const v = Number(setting.value);
    if (!Number.isInteger(v) || v < MIN_HEAP_MB) error = `The heap must be a whole number of at least ${MIN_HEAP_MB} MiB`;
    else heap = v;
  }
  if (!error && heap < MIN_HEAP_MB) error = `The heap would be below ${MIN_HEAP_MB} MiB; raise the memory limit or the heap setting`;

  const remaining = limit - Math.ceil(heap * (1 + GC_FRACTION)) - fixed;
  const maxHeap = Math.max(0, floorTo((limit - fixed - floorSum) / (1 + GC_FRACTION), 16));
  let caps: Caps = caps0;
  let tight = false;
  if (remaining < sum(caps0)) {
    if (remaining >= floorSum) {
      // shrink every cap in proportion so that the worst case still adds up to the limit
      const k = remaining / sum(caps0);
      const g = (v: number, floor: number) => Math.max(floor, floorTo(v * k, 8));
      caps = { metaspace: g(caps0.metaspace, floors.metaspace), direct: g(caps0.direct, floors.direct), codeCache: g(caps0.codeCache, floors.codeCache), stacks: g(caps0.stacks, floors.stacks) };
      if (setting.mode === 'AUTO' || heap <= autoHeap) tight = sum(caps) + Math.ceil(heap * (1 + GC_FRACTION)) + fixed > limit;
      else warnings.push(`A heap of ${heap} MiB is above the recommended ${autoHeap} MiB, so the limits for metaspace, buffers and the JIT are lowered to fit. A server that needs more than that outside the heap will be killed for running out of memory.`);
    } else {
      caps = { ...floors };
      if (setting.mode === 'AUTO') tight = true;
      else if (!error) error = `A heap of ${heap} MiB leaves only ${Math.max(0, remaining)} MiB for metaspace, buffers, the JIT and thread stacks, and they need at least ${floorSum} MiB. Use ${maxHeap} MiB or less, or raise the memory limit.`;
    }
  }
  if (tight) warnings.push(`${limit} MiB is very small for this server type: the heap and the other memory regions cannot all fit, so it can be killed for running out of memory. Raise the limit.`);
  if (!error && setting.mode !== 'AUTO' && heap < autoHeap * 0.6) warnings.push(`A heap of ${heap} MiB is well below the recommended ${autoHeap} MiB; part of the memory limit stays unused.`);

  const gc = Math.round(heap * GC_FRACTION);
  return {
    limitMb: limit, profile, heapMb: heap, metaspaceMb: caps.metaspace, directMb: caps.direct, codeCacheMb: caps.codeCache, stacksMb: caps.stacks,
    gcMb: gc, tmpMb: tmp, safetyMb: safety, reserveMb: Math.max(0, limit - heap), autoHeapMb: autoHeap, mode: setting.mode, uncapped: false, tight, warnings, ...(error ? { error } : {}),
  };
}

/** Roughly what a Paper-class server needs outside the heap (class data, buffers, JIT, stacks, GC); below this a warning is shown. */
const EXTRA_HINT: Record<MemoryProfile, number> = { proxy: 256, server: 384, modded: 640 };
/** The container limit must leave at least this much beyond the heap or the JVM cannot even start. */
export const MIN_EXTRA_MB = 64;

function planManual(limit: number, profile: MemoryProfile, tmp: number, autoHeap: number, heap: number): MemoryPlan {
  const warnings: string[] = [];
  let error: string | undefined;
  if (!Number.isInteger(heap) || heap < MIN_HEAP_MB) error = `The server memory must be a whole number of at least ${MIN_HEAP_MB} MiB`;
  else if (limit < heap + MIN_EXTRA_MB) error = `The container limit (${limit} MiB) must be at least ${MIN_EXTRA_MB} MiB above the server memory (${heap} MiB); Java needs room outside the heap`;
  const h = Number.isFinite(heap) ? heap : 0;
  const extra = Math.max(0, limit - h);
  const hint = EXTRA_HINT[profile];
  if (!error && extra < hint) warnings.push(`Only ${extra} MiB are left outside the ${h} MiB of server memory for class data, buffers, the JIT, thread stacks and /tmp. A ${profile === 'proxy' ? 'proxy' : profile === 'modded' ? 'modded server' : 'server'} usually needs ${hint} MiB or more there; if it is killed for memory, raise the container limit.`);
  return {
    limitMb: limit, profile, heapMb: h, metaspaceMb: 0, directMb: 0, codeCacheMb: 0, stacksMb: 0, gcMb: 0, tmpMb: tmp, safetyMb: 0,
    reserveMb: extra, autoHeapMb: autoHeap, mode: 'MANUAL', uncapped: true, tight: false, warnings, ...(error ? { error } : {}),
  };
}

/** The memory flags of a plan. A cap the administrator sets themselves in the JVM flags wins, so it is left out here. */
export function memoryFlags(plan: MemoryPlan, userFlags: readonly string[] = []): string[] {
  const has = (key: string) => userFlags.some((f) => f.startsWith(`-XX:${key}=`));
  const out = [`-Xms${plan.heapMb}M`, `-Xmx${plan.heapMb}M`];
  if (plan.uncapped) {
    // The server memory is reserved and touched when the JVM starts, so it is really there instead of growing under load.
    if (!userFlags.some((f) => /^-XX:[+-]AlwaysPreTouch$/.test(f))) out.push('-XX:+AlwaysPreTouch');
    return out;
  }
  if (!has('MaxMetaspaceSize')) out.push(`-XX:MaxMetaspaceSize=${plan.metaspaceMb}M`);
  if (!has('MaxDirectMemorySize')) out.push(`-XX:MaxDirectMemorySize=${plan.directMb}M`);
  if (!has('ReservedCodeCacheSize')) out.push(`-XX:ReservedCodeCacheSize=${plan.codeCacheMb}M`);
  return out;
}

/** Aikar's flags, exactly as published at https://docs.papermc.io/paper/aikars-flags (the heap flags are Enderite's). */
export const AIKAR_FLAGS: readonly string[] = [
  '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:+AlwaysPreTouch',
  '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M', '-XX:G1ReservePercent=20', '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15', '-XX:G1MixedGCLiveThresholdPercent=90', '-XX:G1RSetUpdatingPauseTimePercent=5', '-XX:SurvivorRatio=32', '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1', '-Dusing.aikars.flags=https://mcflags.emc.gs', '-Daikars.new.flags=true',
];
/** Velocity's recommended startup flags, as published at https://docs.papermc.io/velocity/tuning/ */
export const VELOCITY_FLAGS: readonly string[] = [
  '-XX:+UseG1GC', '-XX:G1HeapRegionSize=4M', '-XX:+UnlockExperimentalVMOptions', '-XX:+ParallelRefProcEnabled', '-XX:+AlwaysPreTouch', '-XX:MaxInlineLevel=15',
];
export function presetFlags(preset: FlagPreset, profile: MemoryProfile): string[] {
  if (preset !== 'RECOMMENDED') return [];
  return [...(profile === 'proxy' ? VELOCITY_FLAGS : AIKAR_FLAGS)];
}

/** The rows of the budget table, in the order they are listed; they add up to the limit unless the plan is `tight`. */
export function memoryBudgetRows(plan: MemoryPlan): Array<{ key: string; label: string; mb: number; note: string }> {
  if (plan.uncapped) {
    return [
      { key: 'heap', label: 'Server memory (Java heap)', mb: plan.heapMb, note: 'Reserved at start: -Xms and -Xmx are both this size' },
      { key: 'extra', label: 'Everything else', mb: plan.reserveMb, note: 'Class data (metaspace), network buffers, JIT code, thread stacks, garbage-collector data and /tmp; none of them is capped' },
    ];
  }
  return [
    { key: 'heap', label: 'Java heap', mb: plan.heapMb, note: 'Objects: the world, entities, plugin data' },
    { key: 'gc', label: 'Garbage collector', mb: plan.gcMb, note: 'Bookkeeping that grows with the heap' },
    { key: 'metaspace', label: 'Metaspace', mb: plan.metaspaceMb, note: 'Class data of the server, plugins and mods (capped)' },
    { key: 'direct', label: 'Direct buffers', mb: plan.directMb, note: 'Network (Netty) buffers (capped)' },
    { key: 'code', label: 'JIT code cache', mb: plan.codeCacheMb, note: 'Compiled code (capped)' },
    { key: 'stacks', label: 'Thread stacks', mb: plan.stacksMb, note: 'One per thread' },
    { key: 'tmp', label: '/tmp', mb: plan.tmpMb, note: 'Memory-backed temporary files; native libraries are unpacked here' },
    { key: 'safety', label: 'Safety margin', mb: plan.safetyMb, note: 'Kernel and process overhead' },
  ];
}

export interface OomDiagnosis {
  kind: 'off-heap' | 'tmp' | 'heap' | 'unknown';
  text: string;
  suggestedLimitMb: number;
}

const roundUp256 = (mb: number) => Math.ceil(mb / 256) * 256;

/** What Enderite knew about a server's memory when it crashed; stored with the crash and shown on its card. */
export interface CrashMemory {
  limitMb: number; heapMb: number; reserveMb: number; tmpMb: number;
  /** the last sample before the crash (MiB), `null` when the server had no sample yet */
  lastMb: number | null; peakMb: number | null;
  anonMb: number | null; shmemMb: number | null; fileMb: number | null; kernelMb: number | null;
  diagnosis: OomDiagnosis | null;
}

/**
 * Says whether a crash was most likely the Java heap or something outside it, and what limit to try next. A Java
 * `OutOfMemoryError` in the log is authoritative; without one, a kernel kill (exit 137 / OOM flag) is judged from the
 * last samples. Returns `null` when the crash does not look memory-related.
 */
export function diagnoseOom(i: { oomKilled: boolean; logTail: string; memory: Omit<CrashMemory, 'diagnosis'> }): OomDiagnosis | null {
  const m = i.memory;
  const next = (extra: number) => roundUp256(Math.max(m.limitMb + 256, m.limitMb + extra));
  if (/OutOfMemoryError: Java heap space|OutOfMemoryError: GC overhead limit/.test(i.logTail)) {
    return { kind: 'heap', suggestedLimitMb: next(Math.ceil(m.heapMb * 0.25)), text: `Java ran out of heap (${m.heapMb} MiB) before the container limit was reached. Raise the memory limit, or lower view distance, entity counts or plugin caches.` };
  }
  const area = /OutOfMemoryError: (Metaspace|Compressed class space|Direct buffer memory|unable to create native thread)/.exec(i.logTail);
  if (area) {
    return { kind: 'off-heap', suggestedLimitMb: next(Math.ceil(m.limitMb * 0.15)), text: `Java ran out of memory outside the heap (${area[1]}). Those areas live outside the heap and share the rest of the container limit; raise the container limit to give them more room.` };
  }
  if (!i.oomKilled) return null;
  if (m.shmemMb != null && m.tmpMb > 0 && m.shmemMb >= m.tmpMb * 0.8) {
    return { kind: 'tmp', suggestedLimitMb: next(m.tmpMb), text: `The memory-backed /tmp was nearly full (${Math.round(m.shmemMb)} of ${m.tmpMb} MiB). Something writes large temporary files there; it counts against the memory limit.` };
  }
  const peak = m.peakMb ?? m.lastMb;
  if (peak != null && peak >= m.limitMb * 0.85) {
    // The heap is committed up front (-Xms = -Xmx), so what is above it is everything else the process used.
    const outside = Math.max(0, Math.round(peak - m.heapMb));
    if (outside >= m.reserveMb * 0.9) {
      return {
        kind: 'off-heap', suggestedLimitMb: next(Math.ceil(peak * 0.2)),
        text: `The container was killed at its limit. The heap is fixed at ${m.heapMb} MiB, so about ${outside} MiB was used outside it (${m.reserveMb} MiB are reserved for that). Native memory from plugins, mods or the JVM itself used up its share; raise the limit.`,
      };
    }
  }
  return { kind: 'unknown', suggestedLimitMb: next(256), text: 'The kernel killed the container for running out of memory, but there were no samples close to the limit (it grew faster than Enderite samples). Try a higher limit.' };
}
