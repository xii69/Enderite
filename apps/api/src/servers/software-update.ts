import { sameMinor } from '../plugins/spiget';

export interface VersionRow { id: string; kind: 'release' | 'snapshot' | 'other' }

/** Releases newer than `current`, newest first. The list from the upstream is newest first; an unknown current version gives none (we cannot say what is newer). */
export function newerVersions(versions: VersionRow[], current: string, limit = 6): string[] {
  const at = versions.findIndex((v) => v.id === current);
  if (at <= 0) return [];
  return versions.slice(0, at).filter((v) => v.kind === 'release').slice(0, limit).map((v) => v.id);
}

export type PluginFit = 'ok' | 'incompatible' | 'unknown';
export interface PluginRow { id: string; name: string; fileName: string; source: string; gameVersions: string[] }
export interface PluginWarning { id: string; name: string; fileName: string; fit: PluginFit; testedFor: string[] }

/**
 * Compares what each installed plugin's repository says it supports with the target Minecraft version.
 * A plugin with no stated versions (or installed by hand) is "unknown", never "ok": we only vouch for what a repository told us.
 */
export function pluginFits(plugins: PluginRow[], target: string): PluginWarning[] {
  return plugins.map((p) => {
    const fit: PluginFit = !p.gameVersions.length ? 'unknown' : p.gameVersions.some((g) => sameMinor(g, target)) ? 'ok' : 'incompatible';
    return { id: p.id, name: p.name, fileName: p.fileName, fit, testedFor: p.gameVersions.slice(0, 8) };
  }).sort((a, b) => order(a.fit) - order(b.fit) || a.name.localeCompare(b.name));
}
const order = (f: PluginFit) => (f === 'incompatible' ? 0 : f === 'unknown' ? 1 : 2);
