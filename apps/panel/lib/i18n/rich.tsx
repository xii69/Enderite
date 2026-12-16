import { Fragment, type ReactNode } from 'react';
import { fill, type Vars } from './index';

/**
 * A translated sentence with markup inside it: `rich(t('key'), { a: (c) => <a href="…">{c}</a> }, { name })` for a text like
 * "I accept the <a>Minecraft EULA</a>". The tags are split off before the {placeholders} are filled in, so a value that
 * contains "<b>" stays plain text. A tag with no renderer is shown as its text only.
 */
export function rich(text: string, tags: Record<string, (chunk: string) => ReactNode>, vars?: Vars): ReactNode {
  const out: ReactNode[] = [];
  const re = /<(\w+)>([\s\S]*?)<\/\1>/g;
  let last = 0; let i = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(fill(text.slice(last, m.index), vars));
    const render = tags[m[1]!];
    out.push(<Fragment key={i++}>{render ? render(fill(m[2]!, vars)) : fill(m[2]!, vars)}</Fragment>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(fill(text.slice(last), vars));
  return out.length === 1 ? out[0] : out;
}
