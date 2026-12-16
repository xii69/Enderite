/** Helpers for the "Import files" dialog. The numbers come from the daemon; nothing here is estimated. */

export interface InboxInfo {
  name: string; files: number; dirs: number; bytes: number; skipped: number; unreadable: number; truncated: boolean;
  jars: string[]; properties: boolean; serverPort?: string; serverIp?: string; worlds: string[]; inboxFolder: string;
}
export interface ImportResult { files: number; dirs: number; bytes: number; skipped: number; unreadable: string[]; unreadableCount: number }

/** What to tell the administrator after a successful import. Each line is something they may need to act on or know. */
export function importNotes(info: Pick<InboxInfo, 'serverPort' | 'serverIp' | 'jars' | 'properties'> | null, r: Pick<ImportResult, 'skipped' | 'unreadable' | 'unreadableCount'>, opts: { software: string; hasJar: boolean }): string[] {
  const out: string[] = [];
  const proxy = opts.software === 'VELOCITY';
  if (info?.serverIp && !proxy) out.push(`server.properties had server-ip=${info.serverIp}. Enderite clears it automatically each time the server starts, so you do not need to change it.`);
  if (info?.serverPort && info.serverPort !== '25565' && !proxy) out.push(`server.properties had server-port=${info.serverPort}. Inside Enderite the server always listens on 25565; set the port players use on the Network tab.`);
  if (proxy && info?.serverPort && info.serverPort !== '25565') out.push('Check the bind address in velocity.toml; the proxy should listen on 0.0.0.0:25565 inside its container.');
  if (!opts.hasJar && info && info.jars.length > 0) out.push(`The folder contained ${info.jars.length === 1 ? 'a JAR' : 'JARs'} (${info.jars.slice(0, 3).join(', ')}). Choose the server JAR under Installation → Startup.`);
  else if (!opts.hasJar && info && info.jars.length === 0) out.push('No JAR was found in the folder. Install the software on the Installation tab or upload your own JAR.');
  if (r.skipped > 0) out.push(`${r.skipped} link${r.skipped === 1 ? '' : 's'} or special file${r.skipped === 1 ? ' was' : 's were'} not copied (Enderite never copies symbolic links).`);
  if (r.unreadableCount > 0) out.push(`${r.unreadableCount} file${r.unreadableCount === 1 ? '' : 's'} could not be read (${r.unreadable.slice(0, 3).join(', ')}${r.unreadableCount > 3 ? ', …' : ''}). Make the folder readable by Enderite, for example with sudo chown -R enderite:enderite on the inbox copy, then import again; files already copied are simply replaced.`);
  return out;
}

/** The command that puts a folder into the node's inbox with the right owner. Shell-quoted so odd names stay safe. */
export function inboxCommand(source: string, inboxDir: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const name = source.replace(/\/+$/, '').split('/').pop() || 'server';
  return `sudo cp -a ${q(source.replace(/\/+$/, ''))} ${q(`${inboxDir}/${name}`)} && sudo chown -R enderite:enderite ${q(`${inboxDir}/${name}`)}`;
}

export const IMPORT_ARCHIVE_EXT = ['.zip', '.tar.gz', '.tgz', '.tar'];
export const isImportArchive = (n: string) => IMPORT_ARCHIVE_EXT.some((e) => n.toLowerCase().endsWith(e));
/** A name for the temporary upload that cannot clash with the server's own files. */
export const tempArchiveName = (original: string, now = Date.now()) => `enderite-import-${now}${original.toLowerCase().endsWith('.zip') ? '.zip' : original.toLowerCase().endsWith('.tar') ? '.tar' : '.tar.gz'}`;
