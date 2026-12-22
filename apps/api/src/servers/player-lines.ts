/**
 * Reads joins and leaves out of console lines. Everything is anchored to the start of the line, right behind the time and thread
 * that the server itself writes, so nobody can fake a line by saying it in the chat ("[12:00:00 INFO]: <Bob> Eve[/1.2.3.4:5] logged in…").
 */
export type PlayerLine = { kind: 'join' | 'leave'; name: string } | { kind: 'uuid'; name: string; uuid: string };

const PREFIX = String.raw`^(?:\[[^\[\]]*\] ?){1,3}: `; // "[12:00:00 INFO]: ", "[12:00:00] [Server thread/INFO]: ", Forge adds a third part
const NAME = String.raw`(\.?[A-Za-z0-9_]{1,16})`; // Bedrock players joining through Geyser carry a leading "."
const JOIN = new RegExp(String.raw`${PREFIX}${NAME}\[/?[^\]]*(?:\]:\d+)?\] logged in with entity id \d+`);
const LEAVE = new RegExp(String.raw`${PREFIX}${NAME} lost connection: `);
const UUID = new RegExp(String.raw`${PREFIX}UUID of player ${NAME} is ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\s*$`);
const PROXY = new RegExp(String.raw`${PREFIX}\[connected player\] ${NAME} \(/[^)]*\) has (connected|disconnected)`);
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export function parsePlayerLine(raw: string): PlayerLine | null {
  if (raw.length > 2000) return null;
  const line = raw.replace(ANSI, '').replace(/^[\r> ]+/, '');
  let m = JOIN.exec(line);
  if (m) return { kind: 'join', name: m[1]! };
  m = LEAVE.exec(line);
  if (m) return { kind: 'leave', name: m[1]! };
  m = UUID.exec(line);
  if (m) return { kind: 'uuid', name: m[1]!, uuid: m[2]!.toLowerCase() };
  m = PROXY.exec(line);
  if (m) return { kind: m[2] === 'connected' ? 'join' : 'leave', name: m[1]! };
  return null;
}

/** The number of players in the answer to "list": vanilla and Paper, Essentials, and servers before 1.13. */
export function parseListCount(lines: readonly string[]): number | null {
  for (const raw of lines) {
    const line = raw.replace(ANSI, '').replace(/§./g, '');
    const m = new RegExp(String.raw`${PREFIX}There are (\d{1,6})(?:/\d+| of a max| out of)`, 'i').exec(line);
    if (m) return Number(m[1]);
  }
  return null;
}
