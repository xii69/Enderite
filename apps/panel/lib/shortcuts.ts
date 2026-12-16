import { tr } from '@/lib/i18n';
import type { Permission } from '@enderite/shared';

/** Every keyboard shortcut the panel really has. Keep in step with the handlers: the dialog lists exactly these. */
export interface Shortcut { keys: string[][]; what: string }
export interface ShortcutGroup { title: string; items: Shortcut[] }

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  { get title() { return tr('shortcuts.groupAnywhere'); }, items: [
    { keys: [['?']], get what() { return tr('shortcuts.showThisList'); } },
    { keys: [['Ctrl', 'K'], ['⌘', 'K']], get what() { return tr('shortcuts.searchJumpPageServer'); } },
    { keys: [['g', 'then', 'h']], get what() { return tr('shortcuts.goDashboard'); } },
    { keys: [['g', 'then', 's']], get what() { return tr('shortcuts.goServers'); } },
    { keys: [['g', 'then', 'n']], get what() { return tr('shortcuts.goNodes'); } },
    { keys: [['g', 'then', 'a']], get what() { return tr('shortcuts.goAuditLog'); } },
    { keys: [['g', 'then', 'p']], get what() { return tr('shortcuts.goPanelHealthPage'); } },
    { keys: [['g', 'then', 'd']], get what() { return tr('shortcuts.goStorageDiskUse'); } },
    { keys: [['Esc']], get what() { return tr('shortcuts.closeDialogMenuFront'); } },
  ] },
  { get title() { return tr('shortcuts.groupConsole'); }, items: [
    { keys: [['↑'], ['↓']], get what() { return tr('shortcuts.stepThroughCommandsSent'); } },
    { keys: [['Tab']], get what() { return tr('shortcuts.completeHighlightedCommandSuggestion'); } },
  ] },
  { get title() { return tr('shortcuts.groupFiles'); }, items: [
    { keys: [['↑'], ['↓']], get what() { return tr('shortcuts.moveBetweenFilesShift'); } },
    { keys: [['Home'], ['End']], get what() { return tr('shortcuts.firstLastFile'); } },
    { keys: [['Enter']], get what() { return tr('shortcuts.openFileFolder'); } },
    { keys: [['Backspace'], ['Alt', '↑']], get what() { return tr('shortcuts.upFolder'); } },
    { keys: [['F2']], get what() { return tr('shortcuts.rename'); } },
    { keys: [['Delete']], get what() { return tr('shortcuts.deleteSelection'); } },
    { keys: [['Ctrl', 'A']], get what() { return tr('shortcuts.selectEverythingFolder'); } },
    { keys: [['Ctrl', 'C'], ['Ctrl', 'X'], ['Ctrl', 'V']], get what() { return tr('shortcuts.copyCutPasteFiles'); } },
    { keys: [['Ctrl', 'S']], get what() { return tr('shortcuts.saveFileOpenEditor'); } },
  ] },
];

/** "g" then a letter. `any` is the permission list the page needs (empty: everyone). */
export const GO_KEYS: Record<string, { href: string; any?: Permission[] }> = {
  h: { href: '/' },
  s: { href: '/servers', any: ['servers.view'] },
  n: { href: '/nodes', any: ['nodes.view', 'nodes.manage'] },
  a: { href: '/audit', any: ['audit.view'] },
  p: { href: '/health' },
  d: { href: '/storage', any: ['nodes.view', 'nodes.manage'] },
};

export const GO_WINDOW_MS = 1500;

/** True while the user is typing: shortcuts must not steal letters from a field, the editor or the terminal. */
export function isTypingTarget(el: EventTarget | null): boolean {
  const e = el as HTMLElement | null;
  if (!e || typeof e.closest !== 'function') return false;
  return !!e.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, [role="dialog"], [role="menu"], [role="listbox"]');
}

export interface KeyLike { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey?: boolean; target: EventTarget | null }

/**
 * Decides what a key press means. `pending` says whether "g" was pressed a moment ago.
 * Returns the action and whether the "g" prefix is now pending.
 */
export function interpretKey(e: KeyLike, pending: boolean): { action: { type: 'help' } | { type: 'go'; key: string } | null; pending: boolean } {
  if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return { action: null, pending: false };
  if (e.key === '?') return { action: { type: 'help' }, pending: false };
  if (pending && GO_KEYS[e.key.toLowerCase()]) return { action: { type: 'go', key: e.key.toLowerCase() }, pending: false };
  if (e.key === 'g' && !pending) return { action: null, pending: true };
  return { action: null, pending: false };
}
