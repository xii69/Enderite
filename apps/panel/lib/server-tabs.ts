import { isServerTab, type ServerTab } from '@enderite/shared';
import type { SoftwareType } from '@enderite/shared';
import { tr } from '@/lib/i18n';
import { isModLoader, tabShown } from '@/lib/software';

/**
 * Which section of a server's page is open. A section named in the address (`?tab=`) wins; with none, the administrator's own
 * default opens; anything that is not available for this server (a game server has no Shell, an administrator may lack the
 * permission) falls back to Overview. `allowed` says whether the signed-in administrator may use a section.
 */
export function resolveTab(raw: string | null, mine: string | null | undefined, software: SoftwareType, allowed: (t: ServerTab) => boolean): { tab: ServerTab; home: ServerTab } {
  const usable = (x: string | null | undefined): x is ServerTab => isServerTab(x) && tabShown(x, software) && allowed(x);
  const home: ServerTab = usable(mine) ? mine : 'Overview';
  return { home, tab: usable(raw) ? raw : raw === null ? home : 'Overview' };
}

/** The name of a section in the language of the page ("Plugins" is "Mods" on a mod loader). */
export const tabLabel = (tab: ServerTab, software?: SoftwareType) => tr(tab === 'Plugins' && software && isModLoader(software) ? 'server-tab.Mods' : `server-tab.${tab}`);
