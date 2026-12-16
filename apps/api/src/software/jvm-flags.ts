/**
 * User-supplied JVM flags. The daemon enforces the same allowlist (daemon/internal/servers/spec.go); keep them in sync.
 * Agents are limited to `-javaagent:<name>.jar` in the data directory. Heap size is managed by Enderite from the memory limit, so -Xms/-Xmx are rejected here.
 */
const SAFE = [
  /^-Xss[0-9]{1,5}[kKmM]$/,
  /^-XX:[+-]?[A-Za-z0-9_]{1,64}(=[A-Za-z0-9_.:-]{1,64})?$/,
  /^-D[A-Za-z0-9_.-]{1,100}=[A-Za-z0-9_./:@+,-]{0,200}$/,
  /^--add-modules=[A-Za-z0-9_.,]{1,200}$/,
  // -javaagent with a plain jar name in the server's own data directory (the working directory): no path, no agent options.
  /^-javaagent:[A-Za-z0-9][A-Za-z0-9._+-]{0,99}\.jar$/,
];
const FORBIDDEN_XX = ['onerror', 'onoutofmemoryerror', 'flags', 'vmoptionsfile', 'suppressfatalerrormessage'];

export function validateJvmFlags(flags: string[]): string | null {
  if (flags.length > 40) return 'Too many JVM flags';
  for (const f of flags) {
    if (/^-X(ms|mx)/.test(f)) return `${f}: heap size is set from the memory limit, do not pass -Xms/-Xmx`;
    if (!SAFE.some((r) => r.test(f))) return `JVM flag not allowed: ${f}`;
    if (f.startsWith('-XX:')) {
      const name = f.slice(4).replace(/^[+-]/, '').split('=')[0]!.toLowerCase();
      if (FORBIDDEN_XX.includes(name)) return `JVM flag not allowed: ${f}`;
    }
  }
  return null;
}

/**
 * Arguments after the jar (options of the Minecraft server itself). The daemon enforces the same rules
 * (daemon/internal/servers/spec.go: validProgramArg); keep them in sync. "nogui" is added by Enderite, not listed here.
 */
const PROG_OPT = /^--?[A-Za-z][A-Za-z0-9._-]{0,40}(=[A-Za-z0-9_.:+@,-][A-Za-z0-9_.:+@,/-]{0,99})?$/;
const PROG_VAL = /^[A-Za-z0-9_.+@,][A-Za-z0-9_.:+@,/-]{0,99}$/;
const FORBIDDEN_PROG = new Set(['-p', '--port', '--server-port', '--serverport', '-h', '--host', '--hostname', '--server-ip', '--bind']);
export const MAX_PROGRAM_ARGS = 14;

/** True when an argument is one of the port or address options that Enderite manages for Minecraft servers. */
export const isPortOption = (a: string) => FORBIDDEN_PROG.has(a.split('=')[0]!.toLowerCase());

/** app: a plain Java program, which may be given its own port and address options (daemon protocol 17). */
export function validateProgramArgs(args: string[], app = false): string | null {
  if (args.length > MAX_PROGRAM_ARGS) return `Too many program arguments (at most ${MAX_PROGRAM_ARGS})`;
  for (const a of args) {
    if (a === 'nogui') return 'nogui is added automatically; remove it';
    if (a.includes('..')) return `Program argument not allowed: ${a}`;
    if (!app && isPortOption(a)) return `${a}: the port and address are managed by Enderite (Ports tab)`;
    if (!PROG_OPT.test(a) && !PROG_VAL.test(a)) return `Program argument not allowed: ${a}`;
  }
  return null;
}

/** Environment variables of the server process. The daemon enforces the same rules (spec.go: envKeyRe, envValRe, forbiddenEnv). */
const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/;
const ENV_VAL = /^[A-Za-z0-9_./:@+,=-]{0,256}$/;
const FORBIDDEN_ENV = new Set(['LD_PRELOAD', 'LD_LIBRARY_PATH', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS', 'JAVA_OPTS', 'CLASSPATH', 'PATH', 'LD_AUDIT']);
export const MAX_ENV_VARS = 20;
export function validateEnvVars(env: Record<string, string>): string | null {
  const entries = Object.entries(env);
  if (entries.length > MAX_ENV_VARS) return `At most ${MAX_ENV_VARS} environment variables`;
  for (const [k, v] of entries) {
    if (!ENV_KEY.test(k)) return `Environment variable name not allowed: ${k} (capital letters, digits and _, starting with a letter or _)`;
    if (FORBIDDEN_ENV.has(k)) return `${k} cannot be set (it could inject code into the JVM). Use the JVM flags instead.`;
    if (typeof v !== 'string' || !ENV_VAL.test(v)) return `Invalid value for ${k}: letters, digits and _ . / : @ + , = - only (max 256)`;
  }
  return null;
}
