import { tr } from '@/lib/i18n';
/** Pure helpers for the Worlds tab. */

export interface WorldFolder { folder: string; kind: 'Overworld' | 'Nether' | 'The End'; exists: boolean }

/** `level-name` from server.properties (Minecraft's default is "world"). */
export function levelNameOf(properties: string | null): string {
  const m = properties ? /^level-name=(.*)$/m.exec(properties.replace(/\r/g, '')) : null;
  const v = m?.[1]?.trim();
  return v ? v : 'world';
}

/** Vanilla keeps one level as three folders; Paper-family servers do the same. `entries` are the names found in the server folder. */
export function worldFolders(levelName: string, dirs: readonly string[]): WorldFolder[] {
  const has = new Set(dirs);
  return ([[levelName, 'Overworld'], [`${levelName}_nether`, 'Nether'], [`${levelName}_the_end`, 'The End']] as const).map(([folder, kind]) => ({ folder, kind, exists: has.has(folder) }));
}

/** A level name that cannot step out of the server folder or touch something else. */
export const safeLevelName = (n: string) => n !== '' && n !== '.' && n !== '..' && !/[\\/\0]/.test(n);

const KIND_KEY = { Overworld: 'ui-lib.overworld', Nether: 'ui-lib.nether', 'The End': 'ui-lib.theEnd' } as const;
/** The world kind in the page's language ("Overworld" stays the id used in code and tests). */
export const worldKindLabel = (kind: WorldFolder['kind']) => tr(KIND_KEY[kind]);
