import type { JavaRuntimeDto, JavaRuntimeRef } from '@enderite/shared';
import { tr } from '@/lib/i18n';

/** "-Dx=1   --foo" → ["-Dx=1", "--foo"] (flags and program arguments are plain space-separated tokens). */
export const splitArgs = (text: string): string[] => text.split(/\s+/).filter(Boolean);

export const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Runtimes a server on `nodeId` can use right now: installed, on its node and new enough. Too new is only a warning (javaWarning). */
export function usableRuntimes(all: JavaRuntimeDto[], nodeId: string, required: number): JavaRuntimeDto[] {
  return all.filter((r) => r.nodeId === nodeId && r.status === 'READY' && r.major >= required);
}

export const runtimeLabel = (r: Pick<JavaRuntimeRef, 'name' | 'major' | 'version'>): string => `${r.name}${r.version ? ` (${r.version})` : ` (Java ${r.major})`}`;

/** The Java a server runs on, for display. */
export function javaSummary(s: { javaVersion: number; javaImage: string; javaRuntime: JavaRuntimeRef | null }): string {
  return s.javaRuntime ? tr('java-lib.managedRuntime', { runtimeLabel: runtimeLabel(s.javaRuntime) }) : `Java ${s.javaVersion} (${s.javaImage})`;
}

export const STATUS_TEXT: Record<JavaRuntimeDto['status'], string> = { INSTALLING: 'Installing', READY: 'Ready', FAILED: 'Failed' };

/** True while any runtime is still downloading, i.e. while the page should keep polling. */
export const anyInstalling = (all: JavaRuntimeDto[]): boolean => all.some((r) => r.status === 'INSTALLING');

/** Mirrors the API's rule for the custom download form; the API stays authoritative. */
export function customProblem(url: string, sha256: string): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return tr('java-lib.enterFullHttpsAddress'); }
  if (u.protocol !== 'https:') return tr('java-lib.addressMustStartHttps');
  if (!/^[0-9a-fA-F]{64}$/.test(sha256.trim())) return tr('java-lib.checksumMust64Hexadecimal');
  return null;
}

/** Advice while choosing a Java; the API accepts it (old versions on much newer Java often fail, but that is the administrator's call). */
export function javaWarning(required: number, major: number): string | null {
  if (required > 0 && required <= 8 && major > 17) return tr('java-lib.versionsNeedJava8', { major });
  return null;
}
