import { targetFor } from './plugins.service';
import type { PluginSource } from './types';

export interface ProfileItem { source: PluginSource; externalId: string; name: string }
type Software = Parameters<typeof targetFor>[0];

/** A profile made on one software can be applied to another when both load the same kind of content for the same ecosystem. */
export function profileFits(profileSoftware: Software, serverSoftware: Software): string | null {
  const a = targetFor(profileSoftware), b = targetFor(serverSoftware);
  if (!b) return 'This server cannot load plugins or mods';
  if (!a) return 'The profile was made for software that cannot load plugins or mods';
  if (a.dir !== b.dir) return a.dir === 'mods' ? 'This profile contains mods; this server loads plugins' : 'This profile contains plugins; this server loads mods';
  if (a.dir === 'mods') return profileSoftware === serverSoftware ? null : `This profile is for ${profileSoftware.toLowerCase()} mods and cannot be applied to a ${serverSoftware.toLowerCase()} server`;
  if (a.platform !== b.platform) return a.platform === 'VELOCITY' ? 'This profile is for Velocity proxy plugins' : 'This profile is for game-server plugins, not proxy plugins';
  return null;
}

/** What a profile remembers about an installed plugin: where it came from, not which jar. Dependencies are left out; they come back with their parent. */
export function itemsFromInstalled(rows: Array<{ source: string; externalId: string | null; name: string; isDependency: boolean }>): ProfileItem[] {
  const seen = new Set<string>();
  const out: ProfileItem[] = [];
  for (const r of rows) {
    if (r.isDependency || !r.externalId || !['modrinth', 'hangar', 'spigot'].includes(r.source)) continue;
    const k = `${r.source}:${r.externalId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ source: r.source as PluginSource, externalId: r.externalId, name: r.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
