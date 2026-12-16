/** Java versions we ship container images for (eclipse-temurin LTS lines). */
export const IMAGE_MAJORS = [8, 11, 17, 21, 25] as const;

/** Smallest available image major that satisfies the requirement (e.g. Minecraft 1.17 asks for 16 → 17). */
export function imageMajorFor(required: number): number {
  return IMAGE_MAJORS.find((m) => m >= required) ?? IMAGE_MAJORS[IMAGE_MAJORS.length - 1]!;
}

/**
 * Compatibility rules, stated plainly:
 *  - never below what the version requires (Mojang's own `javaVersion` for that release): that cannot start, so it is refused;
 *  - anything newer is allowed. Old versions on a much newer Java may well break, which is only a warning
 *    (javaCompatWarning); the administrator decides.
 */
export function allowedJavaMajors(required: number): number[] {
  return IMAGE_MAJORS.filter((m) => m >= required);
}

/** Advice, never a refusal: old versions (Java 8) on Java 18 or newer often fail (old Paper/Spigot/Forge internals). */
export function javaCompatWarning(required: number, chosen: number): string | null {
  if (required > 0 && required <= 8 && chosen > 17) return `Versions that need Java 8 often fail to start on Java ${chosen} (older server software and mods rely on internals that newer Java removed). You can still use it.`;
  return null;
}

export function javaCompatError(required: number, chosen: number): string | null {
  if (!IMAGE_MAJORS.includes(chosen as (typeof IMAGE_MAJORS)[number])) return `Java ${chosen} is not available (supported: ${IMAGE_MAJORS.join(', ')})`;
  if (chosen < required) return `This version requires Java ${required} or newer (selected: ${chosen})`;
  return null;
}

export function javaImage(template: string, major: number, flavor: 'jre' | 'jdk' = 'jre'): string {
  const img = template.replace('{major}', String(major));
  return flavor === 'jdk' ? img.replace(/jre/g, 'jdk') : img;
}

/** Vendors a runtime can be downloaded from. "CUSTOM" is any https .tar.gz whose sha256 the administrator supplies. */
export const JAVA_VENDORS = [
  { id: 'CORRETTO', label: 'Amazon Corretto', majors: [...IMAGE_MAJORS], custom: false },
  { id: 'TEMURIN', label: 'Eclipse Temurin', majors: [...IMAGE_MAJORS], custom: false },
  { id: 'CUSTOM', label: 'Custom download', majors: [] as number[], custom: true },
] as const;

/** Same rule as javaCompatError, for runtimes whose major comes from the runtime itself (any release, not only the LTS lines). */
export function runtimeCompatError(required: number, major: number): string | null {
  if (major < required) return `This version requires Java ${required} or newer; the selected runtime is Java ${major}`;
  return null;
}
