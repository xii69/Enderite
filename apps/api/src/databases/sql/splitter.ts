import { StringDecoder } from 'node:string_decoder';

/**
 * Splits a stream of SQL text (mysqldump/mariadb-dump output or ours) into statements.
 * Understands quotes ('...' "..." `...` with backslash and doubled-quote escapes), comments (-- , #, block comments
 * including /*!...*\/ conditional ones), and the client command `DELIMITER x` (used around routines and triggers).
 */
export class SqlSplitter {
  private buf = '';
  private delimiter = ';';
  private pos = 0; // scan position inside buf
  private state: 'normal' | 'sq' | 'dq' | 'bt' | 'line' | 'block' = 'normal';
  private stmtStart = 0;

  /** Feed text; returns the statements completed by it. */
  push(text: string): string[] {
    this.buf += text;
    return this.scan(false);
  }

  /** Call once at the end; returns a final statement that had no terminating delimiter. */
  end(): string[] { return this.scan(true); }

  private scan(final: boolean): string[] {
    const out: string[] = [];
    const b = this.buf;
    let i = this.pos;
    const d = () => this.delimiter;
    for (; i < b.length; i++) {
      const ch = b[i]!;
      switch (this.state) {
        case 'sq': case 'dq': {
          const q = this.state === 'sq' ? "'" : '"';
          if (ch === '\\') { if (i + 1 >= b.length && !final) { this.pos = i; return this.compact(out, i); } i++; }
          else if (ch === q) {
            if (i + 1 >= b.length && !final) { this.pos = i; return this.compact(out, i); } // might be a doubled quote
            if (b[i + 1] === q) i++; else this.state = 'normal';
          }
          break;
        }
        case 'bt':
          if (ch === '`') { if (i + 1 >= b.length && !final) { this.pos = i; return this.compact(out, i); } if (b[i + 1] === '`') i++; else this.state = 'normal'; }
          break;
        case 'line': if (ch === '\n') this.state = 'normal'; break;
        case 'block':
          if (ch === '*') { if (i + 1 >= b.length && !final) { this.pos = i; return this.compact(out, i); } if (b[i + 1] === '/') { i++; this.state = 'normal'; } }
          break;
        default: {
          if (ch === "'") { this.state = 'sq'; break; }
          if (ch === '"') { this.state = 'dq'; break; }
          if (ch === '`') { this.state = 'bt'; break; }
          if (ch === '#') { this.state = 'line'; break; }
          if (ch === '-' && (i + 1 >= b.length ? !final : b[i + 1] === '-')) {
            if (i + 1 >= b.length) { this.pos = i; return this.compact(out, i); } // might become "--"
            if (i + 2 >= b.length && !final) { this.pos = i; return this.compact(out, i); } // "--" needs the next character
            if (i + 2 >= b.length || /\s/.test(b[i + 2]!)) { this.state = 'line'; i++; break; }
          }
          if (ch === '/' && b[i + 1] === '*') {
            // /*! and /*M! comments hold executable SQL (the server parses what is inside, quotes included), so they are
            // not skipped; the closing */ is harmless text. mysqldump wraps trigger bodies this way.
            if (!final && i + 3 >= b.length) { this.pos = i; return this.compact(out, i); }
            if (b[i + 2] === '!' || (b[i + 2] === 'M' && b[i + 3] === '!')) { i++; break; }
            this.state = 'block'; i++; break;
          }
          if (ch === '/' && i + 1 >= b.length && !final) { this.pos = i; return this.compact(out, i); }
          // DELIMITER command: only when it starts a statement (nothing but whitespace/comments before it on the line)
          if ((ch === 'D' || ch === 'd') && this.atStatementStart(i)) {
            const rest = b.slice(i, i + 10).toLowerCase();
            if (!final && rest.length < 10 && 'delimiter '.startsWith(rest)) { this.pos = i; return this.compact(out, i); } // the word may still be arriving
          }
          if ((ch === 'D' || ch === 'd') && /^delimiter[ \t]/i.test(b.slice(i, i + 10)) && this.atStatementStart(i)) {
            const nl = b.indexOf('\n', i);
            if (nl === -1 && !final) { this.pos = i; return this.compact(out, i); }
            const lineEnd = nl === -1 ? b.length : nl;
            const arg = b.slice(i + 9, lineEnd).trim();
            if (arg) this.delimiter = arg;
            this.stmtStart = lineEnd + 1;
            i = lineEnd;
            break;
          }
          if (b.startsWith(d(), i)) {
            if (d().length > 1 && i + d().length > b.length && !final) { this.pos = i; return this.compact(out, i); }
            const stmt = skipComments(b.slice(this.stmtStart, i));
            if (stmt) out.push(stmt.trim());
            i += d().length - 1;
            this.stmtStart = i + 1;
          } else if (d().length > 1 && b.length - i < d().length && !final && d().startsWith(b.slice(i))) {
            this.pos = i; return this.compact(out, i); // a delimiter may be split across chunks
          }
        }
      }
    }
    this.pos = i;
    if (final) {
      const rest = skipComments(b.slice(this.stmtStart)).trim();
      if (rest) out.push(rest);
      this.buf = ''; this.pos = 0; this.stmtStart = 0;
      return out;
    }
    return this.compact(out, i);
  }

  private atStatementStart(i: number): boolean {
    const before = this.buf.slice(this.stmtStart, i);
    return isOnlyComments(before);
  }

  /** Drops consumed text so the buffer does not grow with the file. */
  private compact(out: string[], at: number): string[] {
    this.pos = at;
    if (this.stmtStart > 0) {
      this.buf = this.buf.slice(this.stmtStart);
      this.pos -= this.stmtStart;
      this.stmtStart = 0;
    }
    return out;
  }
}

/** Whitespace and comments only? (A statement made of nothing else is skipped.) */
function isOnlyComments(s: string): boolean { return skipComments(s).length === 0; }

/** The text after any leading whitespace and plain comments (conditional /*! comments are code and stay). */
function skipComments(s: string): string {
  let t = s;
  for (;;) {
    t = t.replace(/^\s+/, '');
    if (t.startsWith('--') && (t.length === 2 || /\s/.test(t[2]!))) { const nl = t.indexOf('\n'); t = nl === -1 ? '' : t.slice(nl + 1); continue; }
    if (t.startsWith('#')) { const nl = t.indexOf('\n'); t = nl === -1 ? '' : t.slice(nl + 1); continue; }
    if (t.startsWith('/*') && !t.startsWith('/*!') && !t.startsWith('/*M!')) { const e = t.indexOf('*/'); if (e === -1) return ''; t = t.slice(e + 2); continue; }
    return t;
  }
}

export async function* splitStream(chunks: AsyncIterable<string | Buffer>): AsyncGenerator<string> {
  const sp = new SqlSplitter();
  const dec = new StringDecoder('utf8'); // multi-byte characters can straddle chunks
  for await (const c of chunks) for (const s of sp.push(typeof c === 'string' ? c : dec.write(c))) yield s;
  for (const s of sp.push(dec.end())) yield s;
  for (const s of sp.end()) yield s;
}
