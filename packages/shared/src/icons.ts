/**
 * Icons and their colours: what a sidebar category and a server may use. The API checks every value with these functions and
 * the panel draws from the same lists. A colour is either a name, whose exact shade comes from the theme in use, or a fixed
 * "#rrggbb" that looks the same in every theme. Anything left out is chosen automatically.
 */
export const ICON_COLORS = ['red', 'orange', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'purple', 'pink', 'gray'] as const;
export type IconColor = (typeof ICON_COLORS)[number];

export const ICON_NAMES = [
  'dashboard', 'boxes', 'copy', 'server', 'disk', 'coffee', 'network', 'database', 'layers', 'bellRing', 'bell', 'users', 'scroll', 'heartbeat', 'gear',
  'house', 'pickaxe', 'swords', 'shield', 'crown', 'gem', 'castle', 'mountain', 'tree', 'flame', 'snowflake', 'cloud', 'moon', 'star', 'rocket',
  'gamepad', 'trophy', 'skull', 'ghost', 'bed', 'brush', 'map', 'key', 'wrench', 'flask', 'globe', 'zap',
] as const;
export type IconName = (typeof ICON_NAMES)[number];

/** What somebody chose; a missing or null part is automatic. */
export interface IconChoice { icon?: IconName | null; color?: string | null }
export interface ResolvedIcon { icon: IconName; color: string }

export const isIconName = (v: unknown): v is IconName => typeof v === 'string' && (ICON_NAMES as readonly string[]).includes(v);
export const isThemeIconColor = (v: unknown): v is IconColor => typeof v === 'string' && (ICON_COLORS as readonly string[]).includes(v);
export const ICON_COLOR_PATTERN = new RegExp(`^(?:${ICON_COLORS.join('|')}|#[0-9a-fA-F]{6})$`);
export const isIconColor = (v: unknown): v is string => typeof v === 'string' && ICON_COLOR_PATTERN.test(v);

/** The sidebar's categories (named after their address in the panel) and the icon each one has until it is changed. */
export const CATEGORY_ICONS = {
  dashboard: { icon: 'dashboard', color: 'blue' },
  servers: { icon: 'boxes', color: 'green' },
  templates: { icon: 'copy', color: 'purple' },
  nodes: { icon: 'server', color: 'indigo' },
  storage: { icon: 'disk', color: 'teal' },
  java: { icon: 'coffee', color: 'orange' },
  networks: { icon: 'network', color: 'cyan' },
  databases: { icon: 'database', color: 'lime' },
  redis: { icon: 'layers', color: 'red' },
  notifications: { icon: 'bellRing', color: 'pink' },
  alerts: { icon: 'bell', color: 'yellow' },
  admins: { icon: 'users', color: 'purple' },
  audit: { icon: 'scroll', color: 'teal' },
  health: { icon: 'heartbeat', color: 'red' },
  settings: { icon: 'gear', color: 'gray' },
} as const satisfies Record<string, ResolvedIcon>;
export type Category = keyof typeof CATEGORY_ICONS;
export type CategoryIcons = Partial<Record<Category, IconChoice>>;
export const isCategory = (v: unknown): v is Category => typeof v === 'string' && Object.hasOwn(CATEGORY_ICONS, v);

/** Checks choices sent by a client. Categories that are fully automatic are dropped, so only real choices are stored. */
export function parseCategoryIcons(input: unknown): { icons: CategoryIcons } | { error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { error: 'Send the icons as an object with one entry per category' };
  const icons: CategoryIcons = {};
  for (const [k, v] of Object.entries(input)) {
    if (!isCategory(k)) return { error: 'That category does not exist' };
    if (v === null) continue;
    if (typeof v !== 'object' || Array.isArray(v)) return { error: 'Each category needs an icon, a colour or both' };
    const { icon, color } = v as { icon?: unknown; color?: unknown };
    if (icon != null && !isIconName(icon)) return { error: 'That icon does not exist' };
    if (color != null && !isIconColor(color)) return { error: 'That colour does not exist: use a colour name or #rrggbb' };
    if (icon != null || color != null) icons[k] = { ...(icon != null ? { icon } : {}), ...(color != null ? { color } : {}) };
  }
  return { icons };
}

/** Reads stored choices; anything that is no longer valid is left out instead of breaking the page. */
export function readCategoryIcons(stored: unknown): CategoryIcons {
  if (typeof stored !== 'object' || stored === null) return {};
  const icons: CategoryIcons = {};
  for (const [k, v] of Object.entries(stored)) { const r = parseCategoryIcons({ [k]: v }); if ('icons' in r) Object.assign(icons, r.icons); }
  return icons;
}

const resolve = (choice: IconChoice | null | undefined, auto: ResolvedIcon): ResolvedIcon => ({
  icon: isIconName(choice?.icon) ? choice.icon : auto.icon,
  color: isIconColor(choice?.color) ? choice.color : auto.color,
});
export const categoryIcon = (c: Category, mine?: CategoryIcons | null): ResolvedIcon => resolve(mine?.[c], CATEGORY_ICONS[c]);

/** Words at the start of a part of a server's name that say what the server is for. */
const NAME_HINTS: ReadonlyArray<readonly [IconName, readonly string[]]> = [
  ['house', ['lobby', 'hub', 'spawn']],
  ['bed', ['bedwar']],
  ['cloud', ['skyblock', 'oneblock', 'skywar', 'island']],
  ['skull', ['hardcore', 'anarchy']],
  ['swords', ['pvp', 'duel', 'arena', 'practice', 'faction', 'kitpvp']],
  ['castle', ['rpg', 'dungeon', 'towny', 'kingdom']],
  ['key', ['prison']],
  ['brush', ['creative', 'build', 'plot']],
  ['gamepad', ['minigame', 'game', 'arcade']],
  ['trophy', ['event', 'tournament']],
  ['shield', ['auth', 'login']],
  ['ghost', ['limbo', 'afk']],
  ['flask', ['test', 'dev', 'staging']],
  ['pickaxe', ['survival', 'smp', 'mining']],
];
// both lists are walked by the server's number; their lengths share no factor, so 11 × 12 servers pass before a pair repeats
const AUTO_COLORS: readonly IconColor[] = ['blue', 'orange', 'green', 'pink', 'cyan', 'yellow', 'purple', 'red', 'teal', 'lime', 'indigo'];
const AUTO_ICONS: readonly IconName[] = ['rocket', 'gem', 'mountain', 'star', 'flame', 'tree', 'moon', 'crown', 'globe', 'snowflake', 'zap', 'map'];

/** What a server gets on its own: a shape that fits its name or kind, and the next colour in line, so neighbours differ. */
export function autoServerIcon(s: { name: string; software: string; iconSlot: number }): ResolvedIcon {
  const n = Math.max(0, s.iconSlot - 1);
  const words = s.name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const hint = NAME_HINTS.find(([, starts]) => words.some((w) => starts.some((x) => w.startsWith(x))))?.[0];
  const icon = s.software === 'VELOCITY' ? 'network' : hint ?? (s.software === 'APP' ? 'coffee' : AUTO_ICONS[n % AUTO_ICONS.length]!);
  return { icon, color: AUTO_COLORS[n % AUTO_COLORS.length]! };
}
export const serverIcon = (s: { name: string; software: string; iconSlot: number; icon: string | null; iconColor: string | null }): ResolvedIcon =>
  resolve({ icon: s.icon as IconName | null, color: s.iconColor }, autoServerIcon(s));
