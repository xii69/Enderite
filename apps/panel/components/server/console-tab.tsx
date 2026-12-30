'use client';
import { FormEvent, memo, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Send, Share2, Star, Trash2, X } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { addQuick, choiceLabel, appendLines, consoleFileName, consoleUrl, CURRENT_CHOICES, DEFAULT_HISTORY, filterLines, groupTraces, History, HISTORY_KEY, isRunMark, KEEP_CHOICES, levelOf, LevelFilter, linesToText, parseHistoryPrefs, parseQuick, parseStyled, PREVIOUS_CHOICES, QUICK_KEY, reconnectDelay, RUN_MARK, suggestCommands, type HistoryPrefs } from '@/lib/console';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';
import { useAuth } from '@/components/auth-provider';
import { ShareLogDialog } from '@/components/server/share-log-dialog';

type Link = 'connecting' | 'open' | 'closed' | 'denied';
const COLOR = { error: 'text-danger', warn: 'text-warn', info: 'text-fg', chat: 'text-accent', plain: 'text-muted' } as const;

const ConsoleLine = memo(function ConsoleLine({ line }: { line: string }) {
  const { t } = useT();
  if (isRunMark(line)) return <div role="separator" data-testid="run-mark" className="my-2 flex items-center gap-2 text-[11px] text-muted"><span className="h-px flex-1 border-t border-dashed border-border" />{t('console-tab.serverWasStartedAgain')}<span className="h-px flex-1 border-t border-dashed border-border" /></div>;
  const segs = parseStyled(line);
  const styled = segs.some((s) => s.color || s.bold || s.italic || s.underline || s.strike);
  return (
    <div className={cn('whitespace-pre-wrap break-words', !styled && COLOR[levelOf(line)])}>
      {segs.map((s, i) => (
        <span key={i} style={{ color: s.color, fontWeight: s.bold ? 700 : undefined, fontStyle: s.italic ? 'italic' : undefined,
          textDecoration: [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean).join(' ') || undefined }}>{s.text}</span>
      ))}
    </div>
  );
});

/** An exception whose stack trace is folded: the line naming it stays, the "at …" lines open on demand. */
const TraceBlock = memo(function TraceBlock({ head, rest }: { head: string; rest: string[] }) {
  const { t } = useT();
  return (
    <details data-testid="stack-trace" className="group">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <ConsoleLine line={head} />
        <span className="text-[11px] text-muted group-open:hidden">{t('console-tab.moreLinesStackTrace', { rest: rest.length })}</span>
        <span className="hidden text-[11px] text-muted group-open:inline">{t('console-tab.stackTraceLinesClick', { rest: rest.length })}</span>
      </summary>
      <div className="border-l border-border pl-3">{rest.map((l, i) => <ConsoleLine key={i} line={l} />)}</div>
    </details>
  );
});

const WINDOW = 1500;

export function ConsoleTab({ server }: { server: ServerDto }) {
  const { t: tx } = useT();
  const [lines, setLines] = useState<string[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [link, setLink] = useState<Link>('connecting');
  const [cmd, setCmd] = useState('');
  const [sharing, setSharing] = useState(false);
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<LevelFilter>('all');
  const [quick, setQuick] = useState<string[]>([]);
  const [prefs, setPrefs] = useState<HistoryPrefs>(() => { try { return parseHistoryPrefs(localStorage.getItem(HISTORY_KEY)); } catch { return { ...DEFAULT_HISTORY }; } });
  const [windowSize, setWindowSize] = useState(WINDOW);
  const dropped = useRef(0);
  const [hist, setHist] = useState<string[]>([]);
  const [pick, setPick] = useState(-1);
  const wsRef = useRef<WebSocket | null>(null);
  const history = useRef(new History());
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pending = useRef<string[]>([]);
  const raf = useRef(0);
  // Saved commands belong to the account (every server shows them). Commands this browser saved earlier for this server are moved over once.
  useEffect(() => {
    let live = true;
    void api<{ quickCommands: string[] }>('GET', '/servers/preferences').then(async (r) => {
      let list = r.quickCommands;
      try {
        const old = parseQuick(localStorage.getItem(QUICK_KEY(server.id)));
        if (old.length) {
          const merged = old.reduce((acc, c) => addQuick(acc, c), list);
          if (merged.length !== list.length) list = (await api<{ commands: string[] }>('PUT', '/servers/quick-commands', { commands: merged })).commands;
          localStorage.removeItem(QUICK_KEY(server.id));
        }
      } catch { /* the old list stays in this browser for the next try */ }
      if (live) setQuick(list);
    }, () => undefined);
    return () => { live = false; };
  }, [server.id]);
  const saveQuick = (list: string[]) => { const prev = quick; setQuick(list); api('PUT', '/servers/quick-commands', { commands: list }).then((r) => setQuick((r as { commands: string[] }).commands), (e) => { setQuick(prev); setNotices((n) => [...n.slice(-4), tx('console-tab.couldSaveCommandList', { message: (e as Error).message })]); }); };
  // a run mark at the very top, or two in a row, separates nothing
  const shown = filterLines(lines, query, level).filter((l, i, a) => !isRunMark(l) || (i > 0 && !isRunMark(a[i - 1]!)));
  const blocks = groupTraces(shown);
  const visible = blocks.slice(Math.max(0, blocks.length - windowSize));
  const hidden = blocks.length - visible.length;
  useEffect(() => { setWindowSize(WINDOW); }, [query, level]);
  const suggestions = suggestCommands(cmd, quick, hist);
  const { canOn } = useAuth();
  const mayCommand = canOn(server.id, 'servers.console.command');
  const canSend = mayCommand && (server.state === 'RUNNING' || server.state === 'STARTING');

  const keep = useRef(prefs.keep);
  keep.current = prefs.keep;
  const flush = useCallback(() => {
    raf.current = 0;
    const batch = pending.current; pending.current = [];
    setLines((cur) => { const next = appendLines(cur, batch, keep.current); dropped.current += cur.length + batch.length - next.length; return next; });
  }, []);

  useEffect(() => {
    let closed = false; let attempt = 0; let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      if (closed) return;
      setLink('connecting');
      const ws = new WebSocket(consoleUrl(window.location.origin, server.id, prefs));
      wsRef.current = ws;
      // every connection starts with the recent history again, so what an earlier connection showed is replaced, not repeated
      ws.onopen = () => { attempt = 0; setLink('open'); setNotices([]); pending.current = []; dropped.current = 0; setLines([]); };
      ws.onmessage = (ev) => {
        let m: { type?: string; line?: string; lines?: unknown; message?: string };
        try { m = JSON.parse(String(ev.data)); } catch { return; }
        if ((m.type === 'line' && typeof m.line === 'string') || (m.type === 'lines' && Array.isArray(m.lines)) || m.type === 'run') {
          if (m.type === 'line') pending.current.push(m.line!);
          else if (m.type === 'lines') pending.current.push(...(m.lines as unknown[]).filter((x): x is string => typeof x === 'string'));
          else pending.current.push(RUN_MARK);
          if (!raf.current) raf.current = requestAnimationFrame(flush);
        } else if (m.type === 'error' && m.message) setNotices((n) => [...n.slice(-4), m.message!]);
      };
      ws.onclose = (ev) => {
        if (closed) return;
        // 4401: the API closed the console because this sign-in or permission is gone; retrying would only be refused again
        if (ev.code === 4401) { setLink('denied'); return; }
        setLink('closed'); timer = setTimeout(connect, reconnectDelay(attempt++));
      };
      ws.onerror = () => ws.close();
    };
    connect();
    return () => { closed = true; clearTimeout(timer); if (raf.current) cancelAnimationFrame(raf.current); wsRef.current?.close(); };
  }, [server.id, flush, prefs]);

  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines]);

  function send(e: FormEvent) {
    e.preventDefault();
    const c = cmd.trim();
    if (!c || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'command', command: c }));
    history.current.push(c);
    setHist((h) => [...h.filter((x) => x !== c), c].slice(-100));
    setCmd('');
    setPick(-1);
  }

  // the dialog stays outside the card: inside, the card would hold it back from covering the page
  return (<>
    {sharing && <ShareLogDialog serverId={server.id} onClose={() => setSharing(false)} />}
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-y-1 text-xs">
        <span className={cn('inline-flex items-center gap-1.5', link === 'open' ? 'text-ok' : 'text-muted')} role="status">
          <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full bg-current', link === 'connecting' && 'animate-pulse')} />
          {link === 'open' ? tx('console-tab.connected') : link === 'connecting' ? tx('console-tab.connecting') : link === 'denied' ? tx('console-tab.closedSignAgainAsk') : tx('console-tab.disconnectedRetrying')}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => {
            const url = URL.createObjectURL(new Blob([linesToText(shown)], { type: 'text/plain' }));
            const a = document.createElement('a'); a.href = url; a.download = consoleFileName(server.name); a.click(); URL.revokeObjectURL(url);
          }} disabled={shown.length === 0}><Download size={13} aria-hidden />{tx(query || level !== 'all' ? 'console-tab.downloadFilteredLog' : 'console-tab.downloadLog')}</Button>
          {mayCommand && <Button size="sm" variant="ghost" onClick={() => setSharing(true)}><Share2 size={13} aria-hidden />{tx('share.button')}</Button>}
          <Button size="sm" variant="ghost" onClick={() => setLines([])}><Trash2 size={13} aria-hidden />{tx('console-tab.clearView')}</Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input aria-label={tx('console-tab.searchConsole')} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tx('console-tab.searchOutput')} className="h-8 w-56 rounded-md border border-border bg-bg px-2 text-sm" />
        <select aria-label={tx('console-tab.showLines')} value={level} onChange={(e) => setLevel(e.target.value as LevelFilter)} className="h-8 rounded-md border border-border bg-bg px-2 text-sm">
          <option value="all">{tx('console-tab.allLines')}</option><option value="warn">{tx('console-tab.warningsErrors')}</option><option value="error">{tx('console-tab.errorsOnly')}</option>
        </select>
        {(query || level !== 'all') && <span className="text-muted tabular-nums" data-testid="console-filter-count">{tx('console-tab.lines', { shown: shown.length, lines: lines.length })}</span>}
        <details className="relative" data-testid="history-settings">
          <summary className="cursor-pointer rounded-md border border-border px-2 py-1.5 text-muted hover:text-fg">{tx('console-tab.logHistory')}</summary>
          <div className="absolute left-0 z-20 mt-1 w-72 space-y-2 rounded-lg border border-border bg-surface p-3 shadow-xl">
            {([[tx('console-tab.loadRun'), 'current', CURRENT_CHOICES], [tx('console-tab.loadRunBefore'), 'previous', PREVIOUS_CHOICES], [tx('console-tab.keepPage'), 'keep', KEEP_CHOICES]] as const).map(([label, key, choices]) => (
              <label key={key} className="block text-xs text-muted">{label}
                <select value={prefs[key]} onChange={(e) => { const next = parseHistoryPrefs(JSON.stringify({ ...prefs, [key]: Number(e.target.value) })); setPrefs(next); try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* applies to this page only */ } }}
                  className="mt-1 block h-9 w-full rounded-md border border-border bg-bg px-2 text-sm text-fg">{choices.map(([n]) => <option key={n} value={n}>{choiceLabel(n)}</option>)}</select></label>
            ))}
            <p className="text-[11px] leading-4 text-muted">{tx('console-tab.appliesWhenConsoleConnects')}</p>
          </div>
        </details>
        <span className="text-muted tabular-nums" data-testid="console-count">{lines.filter((l) => !isRunMark(l)).length.toLocaleString()} {tx('console-tab.linesLoaded')}</span>
      </div>
      <div ref={box} role="log" aria-label={tx('console-tab.serverConsoleOutput')} tabIndex={0}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
        className="h-[60vh] min-h-72 overflow-auto overscroll-contain lg:h-[calc(100vh-18rem)] rounded-md border border-border bg-bg p-3 font-mono text-[12px] leading-5">
        {lines.length === 0 && <p className="text-muted">{link === 'open' ? tx('console-tab.noOutputYetStart') : tx('console-tab.waitingConnection')}</p>}
        {lines.length > 0 && shown.length === 0 && <p className="text-muted">{tx('console-tab.noLineMatches')}</p>}
        {hidden > 0 && <button type="button" data-testid="show-earlier" onClick={() => { const el = box.current; const before = el?.scrollHeight ?? 0; stick.current = false; setWindowSize((w) => w + 2000); requestAnimationFrame(() => { if (el) el.scrollTop += el.scrollHeight - before; }); }} className="mb-2 w-full rounded-md border border-border py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg">{tx('console-tab.showEarlierLinesShown', { min: Math.min(2000, hidden).toLocaleString(), hidden: hidden.toLocaleString() })}</button>}
        {visible.map((b) => b.kind === 'trace' ? <TraceBlock key={b.index + dropped.current} head={b.head} rest={b.rest} /> : <ConsoleLine key={b.index + dropped.current} line={b.text} />)}
      </div>
      {notices.map((n, i) => <p key={i} role="alert" className="text-xs text-warn">{n}</p>)}
      {mayCommand && quick.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label={tx('console-tab.savedCommands')} data-testid="quick-commands">
          {quick.map((q) => (
            <span key={q} className="inline-flex items-center overflow-hidden rounded-md border border-border text-xs">
              <button type="button" disabled={!canSend || link !== 'open'} onClick={() => { wsRef.current?.send(JSON.stringify({ type: 'command', command: q })); }} className="px-2 py-1 font-mono hover:bg-surface-2 disabled:opacity-50" title={tx('console-tab.sendNow')}>{q}</button>
              <button type="button" aria-label={tx('console-tab.removeSavedCommand', { q })} onClick={() => saveQuick(quick.filter((x) => x !== q))} className="border-l border-border px-1.5 py-1 text-muted hover:text-fg"><X size={11} aria-hidden /></button>
            </span>
          ))}
        </div>
      )}
      {suggestions.length > 0 && canSend && (
        <ul role="listbox" aria-label={tx('console-tab.commandSuggestions')} className="flex flex-wrap gap-1.5 text-xs" data-testid="command-suggestions">
          {suggestions.map((c, i) => <li key={c} role="option" aria-selected={i === pick}><button type="button" onClick={() => { setCmd(c); setPick(-1); }} className={cn('rounded-md border border-border px-2 py-1 font-mono hover:bg-surface-2', i === pick && 'bg-surface-2')}>{c}</button></li>)}
          <li className="self-center text-muted">{tx('console-tab.tabCompletesFirstFixed')}</li>
        </ul>
      )}
      {mayCommand && <form onSubmit={send} className="sticky bottom-[calc(var(--nav-h)+env(safe-area-inset-bottom)+3.5rem)] z-10 -mx-1 flex gap-2 bg-surface px-1 py-1 lg:static lg:mx-0 lg:p-0 [html[data-kb='1']_&]:bottom-0" aria-label={tx('console-tab.sendConsoleCommand')}>
        <input aria-label={tx('console-tab.consoleCommand')} autoComplete="off" autoCapitalize="off" autoCorrect="off" enterKeyHint="send" spellCheck={false} disabled={!canSend || link !== 'open'}
          placeholder={canSend ? tx('console-tab.typeCommandWithoutLeading') : tx('console-tab.serverMustRunningAccept')}
          value={cmd} onChange={(e) => setCmd(e.target.value)} maxLength={1000}
          onKeyDown={(e) => {
            if (e.key === 'Tab' && suggestions.length > 0) { e.preventDefault(); setCmd(suggestions[Math.max(0, pick)] ?? suggestions[0]!); setPick(-1); return; }
            if (e.key === 'ArrowUp') { const p = history.current.prev(); if (p !== null) { setCmd(p); e.preventDefault(); } }
            if (e.key === 'ArrowDown') { const n = history.current.next(); if (n !== null) { setCmd(n); e.preventDefault(); } }
          }}
          className="h-11 min-w-0 flex-1 rounded-md pointer-fine:h-9 border border-border bg-bg px-3 font-mono text-sm text-fg placeholder:text-muted/60 focus:border-accent disabled:opacity-50" />
        {/* touch screens have no arrow keys: step through the command history with buttons */}
        <Button type="button" variant="secondary" size="icon" className="hidden h-11 w-11 pointer-coarse:inline-flex" aria-label={tx('console-tab.previousCommand')} onClick={() => { const p = history.current.prev(); if (p !== null) setCmd(p); }}><ChevronUp size={14} aria-hidden /></Button>
        <Button type="button" variant="secondary" size="icon" className="hidden h-11 w-11 pointer-coarse:inline-flex" aria-label={tx('console-tab.nextCommand')} onClick={() => { const n = history.current.next(); if (n !== null) setCmd(n); }}><ChevronDown size={14} aria-hidden /></Button>
        <Button type="button" variant="secondary" size="icon" aria-label={tx('console-tab.saveCommand')} title={tx('console-tab.saveQuickCommandKept')} disabled={!cmd.trim() || quick.includes(cmd.trim())} onClick={() => saveQuick(addQuick(quick, cmd))}><Star size={14} aria-hidden /></Button>
        <Button type="submit" disabled={!canSend || link !== 'open' || !cmd.trim()}><Send size={14} aria-hidden />{tx('console-tab.send')}</Button>
      </form>}
    </Card>
  </>);
}
