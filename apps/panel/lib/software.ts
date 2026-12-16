import type { SoftwareType } from '@enderite/shared';

/** Kinds that load mods from a mods/ folder (everything else loads plugins from plugins/). */
export const MOD_LOADERS: SoftwareType[] = ['FABRIC', 'FORGE', 'NEOFORGE'];
export const isModLoader = (s: SoftwareType) => MOD_LOADERS.includes(s);

/** A plain Java program: no Minecraft version, EULA, server.properties, players, worlds or plugins. */
export const isApp = (s: SoftwareType) => s === 'APP';
/** The Java lines the stock images cover. */
export const JAVA_CHOICES = [8, 11, 17, 21, 25] as const;
export const DEFAULT_APP_JAVA = 21;

/** Whether a tab of the server page makes sense for this software. */
export function tabShown(tab: string, s: SoftwareType): boolean {
  if (tab === 'Shell') return isApp(s);
  if (isApp(s)) return !['Players', 'Worlds', 'Config', 'Plugins'].includes(tab);
  if (tab === 'Config' || tab === 'Players' || tab === 'Worlds') return s !== 'VELOCITY';
  if (tab === 'Plugins') return s !== 'VANILLA';
  return true;
}

/** Kinds whose upstream offers selectable builds (Paper family: numbered builds; mod loaders: loader versions). */
export const HAS_BUILDS: SoftwareType[] = ['PAPER', 'PURPUR', 'LEAF', 'FOLIA', 'VELOCITY', 'FABRIC', 'FORGE', 'NEOFORGE'];

/** "#9 · stable" for Paper's numbered builds, "0.16.9 · stable" for loader versions. */
export function buildLabel(b: { id: string; channel: string }): string {
  return `${/^\d+$/.test(b.id) ? `#${b.id}` : b.id} · ${b.channel.toLowerCase()}`;
}

/** What the extra-content tab is called for this software. */
export const contentNoun = (s: SoftwareType) => (isModLoader(s) ? 'Mods' : 'Plugins');

/** Which repositories can supply content for this software (mods come from Modrinth only). */
export function sourcesFor<T extends string>(s: SoftwareType, all: readonly T[]): T[] {
  return isModLoader(s) ? all.filter((x) => x === 'modrinth') : s === 'VELOCITY' ? all.filter((x) => x !== 'spigot') : [...all];
}
