/** Problems that can be recognised in a server's log, with what to do about them. Pure, so it is unit-tested on real log lines. */
export interface Hint { id: string; severity: 'error' | 'warn' | 'info'; title: string; text: string; evidence: string }

interface Rule { id: string; severity: Hint['severity']; re: RegExp; build: (m: RegExpExecArray) => { title: string; text: string } }

const javaFor = (classMajor: number) => classMajor - 44; // class file major 65 = Java 21

const RULES: Rule[] = [
  {
    id: 'fonts', severity: 'error', re: /Fontconfig head is null|FontConfiguration\.|Could not initialize class sun\.awt\.X11FontManager|java\.lang\.UnsatisfiedLinkError.*libfontmanager|libfreetype/,
    build: () => ({ title: 'A plugin needs fonts the Java image does not have', text: 'Plugins that draw text or images (map, GUI and hologram plugins) use java.awt, which needs fontconfig, FreeType and a font. Enderite adds them to the Java image on nodes with daemon protocol 13 or newer; check the Health card for the font status and update the daemon if it asks for it.' }),
  },
  {
    id: 'native-exec', severity: 'error', re: /failed to map segment from shared object|cannot be executed|noexec/i,
    build: () => ({ title: 'Native libraries cannot run', text: "The container's /tmp was not executable, so libraries such as Netty's epoll and JNA could not load. Update the node's daemon to protocol 12 or newer; the server picks the fix up on its next start." }),
  },
  {
    id: 'java-version', severity: 'error', re: /Unsupported class file major version (\d+)|UnsupportedClassVersionError:.*version (\d+)\.0/,
    build: (m) => {
      const major = Number(m[1] ?? m[2]);
      return { title: `A plugin or the server needs Java ${javaFor(major)} or newer`, text: `Something in the log was compiled for Java ${javaFor(major)}. Change the Java version under Installation → Startup (a stopped server only), or use a plugin version for your Java.` };
    },
  },
  {
    id: 'oom', severity: 'error', re: /java\.lang\.OutOfMemoryError: ([A-Za-z ]+)/,
    build: (m) => ({ title: `Java ran out of memory (${m[1]!.trim()})`, text: 'Raise the memory limit, or check the crash card and the memory breakdown on the Overview for where it went.' }),
  },
  {
    id: 'port', severity: 'error', re: /Address already in use|FAILED TO BIND TO PORT|Failed to bind to port/i,
    build: () => ({ title: 'The port is already in use', text: 'Another program or server uses this port on the node. Pick another host port on the Network tab.' }),
  },
  {
    id: 'eula', severity: 'error', re: /You need to agree to the EULA/,
    build: () => ({ title: 'The Minecraft EULA is not accepted', text: 'Accept it when creating the server, or set eula=true in eula.txt.' }),
  },
  {
    id: 'plugin-failed', severity: 'warn', re: /Could not load 'plugins\/([^']+\.jar)'|Error occurred while enabling ([A-Za-z0-9_ .-]+?) v?[0-9]/,
    build: (m) => ({ title: `A plugin failed to load: ${m[1] ?? m[2]}`, text: 'Read the lines around the error in the console. Common causes: a plugin built for another Minecraft or Java version, or a missing dependency. Disable it in Plugins until it is updated.' }),
  },
  {
    id: 'unsatisfied-link', severity: 'warn', re: /UnsatisfiedLinkError: ([^\n]{0,120})/,
    build: (m) => ({ title: 'A native library is missing', text: `The JVM could not load a native library (${m[1]!.trim()}). The plugin may need a system library that the Java image does not include.` }),
  },
  {
    id: 'cant-keep-up', severity: 'warn', re: /Can't keep up! Is the server overloaded\?/,
    build: () => ({ title: 'The server is falling behind (ticks take too long)', text: 'Check CPU usage and the TPS/MSPT on the Overview. Raise the CPU limit, lower view distance or entity counts, or run a profiler.' }),
  },
];

/** Looks through log lines (oldest first) and returns at most one hint per problem, errors first. */
/** Lines every Minecraft server (and Velocity) prints when it starts; the console log keeps lines from earlier runs, so only what follows the last one is current. */
const START_LINE = /Starting minecraft server version|Starting org\.bukkit\.craftbukkit\.Main|Booting up Velocity|Loading libraries, please wait/;

/** The part of the log that belongs to the latest run. With no start line in the tail (a very long run), the whole tail is used. */
export function currentRun(lines: string[]): string[] {
  for (let i = lines.length - 1; i >= 0; i--) if (START_LINE.test((lines[i] ?? '').slice(0, 600))) return lines.slice(i);
  return lines;
}

export function diagnose(lines: string[]): Hint[] {
  const found = new Map<string, Hint>();
  for (const raw of currentRun(lines)) {
    const line = raw.slice(0, 600);
    for (const r of RULES) {
      if (found.has(r.id)) continue;
      const m = r.re.exec(line);
      if (!m) continue;
      const { title, text } = r.build(m);
      found.set(r.id, { id: r.id, severity: r.severity, title, text, evidence: line.trim().slice(0, 240) });
    }
  }
  const order = { error: 0, warn: 1, info: 2 } as const;
  return [...found.values()].sort((a, b) => order[a.severity] - order[b.severity]);
}
