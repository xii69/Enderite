'use client';
import { useAuth } from '@/components/auth-provider';
import { trn, tr } from '@/lib/i18n';
import dynamic from 'next/dynamic';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Archive, ChevronRight, ClipboardPaste, Copy, CopyPlus, Download, File as FileIcon, FileArchive, FileCode, FileImage, FilePlus, FileText, Folder, FolderOpen, FolderPlus,
  History, MoreHorizontal, PackageOpen, Pencil, RefreshCw, Scissors, Search, Trash2, Upload, X,
} from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api, uploadWithProgress } from '@/lib/api';
import { collectDropped, type DroppedFile } from '@/lib/dropped';
import {
  archiveStem, breadcrumbs, canPreview, clickSelection, defaultZipName, ensureZipName, fileKind, type FileEntry, isArchiveName, joinPath, languageFor, looksEditable, matchesFilter, movesIntoItself, parentPath, type Sort,
  sortEntries, validEntryName,
} from '@/lib/files';
import { useUrlParams } from '@/lib/url-state';
import { validate } from '@/lib/validate';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ContextMenu, type MenuItem } from '@/components/ui/context-menu';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { CancelButton, Modal } from '@/components/ui/modal';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import { FileCopies } from './file-copies';

const CodeEditor = dynamic(() => import('./code-editor'), { ssr: false, loading: () => <p className="grid h-[28rem] place-items-center text-sm text-muted">{tr('files-tab.loadingEditor')}</p> });

/** sha256 is of the text in `original`; a node with an old daemon does not send one. */
interface Opened { path: string; original: string; value: string; sha256?: string }
/** What the server has now, when it is no longer what was opened. `theirs` is null when the file is gone. */
interface Conflict { path: string; theirs: { content: string; binary: boolean; sha256?: string } | null }
interface VersionRow { id: string; size: number; by: string | null; at: string }
interface FoundRow { path: string; name: string; type: 'file' | 'dir'; size: number }
interface Found { query: string; matches: FoundRow[]; truncated: boolean; folders: number }
interface Preview { name: string; url: string | null; error: string }
interface Clip { mode: 'copy' | 'cut'; dir: string; names: string[] }
interface Job { status: 'running' | 'succeeded' | 'failed'; progress: number; error: string | null; result: unknown }
type Dlg =
  | { k: 'prompt'; title: string; label: string; initial: string; confirm: string; validate?: (v: string) => string | null; onSubmit: (v: string) => void }
  | { k: 'confirm'; title: string; body: React.ReactNode; confirm: string; danger?: boolean; onConfirm: () => void };
interface MenuState { x: number; y: number; names: string[] }
interface Uploading { done: number; total: number; current: string; pct: number }

const MIME = 'application/x-enderite-files';
const SORT_KEY = 'enderite.files.sort';
const q = encodeURIComponent;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanDir = (p: string | null) => (p ?? '').split('/').filter((s) => s && s !== '.' && s !== '..').join('/');
const plural = (n: number, w: 'item' | 'file' | 'match' | 'warning' | 'syntaxError') => trn(`files-tab.count.${w}`, n);

function KindIcon({ e }: { e: FileEntry }) {
  switch (fileKind(e)) {
    case 'folder': return <Folder size={16} className="shrink-0 text-accent" aria-hidden />;
    case 'archive': return <FileArchive size={16} className="shrink-0 text-warn" aria-hidden />;
    case 'image': return <FileImage size={16} className="shrink-0 text-ok" aria-hidden />;
    case 'code': return <FileCode size={16} className="shrink-0 text-sky-400" aria-hidden />;
    case 'text': return <FileText size={16} className="shrink-0 text-muted" aria-hidden />;
    case 'jar': return <PackageOpen size={16} className="shrink-0 text-violet-400" aria-hidden />;
    default: return <FileIcon size={16} className="shrink-0 text-muted" aria-hidden />;
  }
}

export function FilesTab({ server, onImport }: { server: ServerDto; onImport?: () => void }) {
  const { t: tx } = useT();
  const { confirm: ask } = useDialogs();
  const url = useUrlParams();
  const { canOn } = useAuth();
  const mayEdit = canOn(server.id, 'servers.files.edit'), mayDelete = canOn(server.id, 'servers.files.delete');
  const dir = cleanDir(url.get('path'));
  const openName = url.get('open');

  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState(''); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<{ label: string; progress: number } | null>(null);
  const [uploading, setUploading] = useState<Uploading | null>(null);
  const [open, setOpen] = useState<Opened | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<Sort>({ key: 'name', dir: 'asc' });
  const [clip, setClip] = useState<Clip | null>(null);
  const [dlg, setDlg] = useState<Dlg | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null); // folder path being hovered by a drag
  const [fileDrag, setFileDrag] = useState(false);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [found, setFound] = useState<Found | null>(null);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);
  const dragDepth = useRef(0);
  const dirty = !!open && open.value !== open.original;

  useEffect(() => { try { const s = JSON.parse(localStorage.getItem(SORT_KEY) ?? 'null') as Sort | null; if (s && ['name', 'size', 'modified'].includes(s.key) && ['asc', 'desc'].includes(s.dir)) setSort(s); } catch { /* default */ } }, []);
  const changeSort = (key: Sort['key']) => setSort((s) => { const n: Sort = { key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }; try { localStorage.setItem(SORT_KEY, JSON.stringify(n)); } catch { /* private mode */ } return n; });

  const load = useCallback(async (d: string) => {
    const my = ++reqId.current;
    try {
      const r = await api<{ entries: FileEntry[] }>('GET', `/servers/${server.id}/files?path=${q(d)}`);
      if (my !== reqId.current) return;
      setEntries(r.entries); setError('');
      setSel((s) => { const names = new Set(r.entries.map((e) => e.name)); const n = new Set([...s].filter((x) => names.has(x))); return n.size === s.size ? s : n; });
    } catch (e) { if (my === reqId.current) { setError((e as Error).message); setEntries([]); } }
  }, [server.id]);
  useEffect(() => { setEntries(null); setSel(new Set()); setAnchor(null); setCursor(null); setFilter(''); setMenu(null); void load(dir); }, [dir, load]);
  const reload = useCallback(() => load(dir), [load, dir]);

  // the editor follows the URL, so the browser's back button closes it
  const openRef = useRef<Opened | null>(null); openRef.current = open;
  useEffect(() => {
    if (!openName) { setOpen(null); return; }
    const path = joinPath(dir, openName);
    if (openRef.current?.path === path) return;
    let dead = false;
    api<{ binary: boolean; content: string; sha256?: string }>('GET', `/servers/${server.id}/files/content?path=${q(path)}`).then((f) => {
      if (dead) return;
      if (f.binary) { setError(tx('files-tab.binaryFileDownloadInstead', { openName })); url.set({ open: null }, 'replace'); return; }
      setOpen({ path, original: f.content, value: f.content, sha256: f.sha256 });
    }).catch((e) => { if (!dead) { setError((e as Error).message); url.set({ open: null }, 'replace'); } });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openName, dir, server.id]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const checked = useDeferredValue(open ? open.value : '');
  const issues = useMemo(() => (open ? validate(open.path, checked) : []), [open?.path, checked]); // eslint-disable-line react-hooks/exhaustive-deps
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const loadVersions = useCallback((path: string) => {
    api<VersionRow[]>('GET', `/servers/${server.id}/files/versions?path=${q(path)}`).then(setVersions).catch(() => setVersions([]));
  }, [server.id]);
  const openedPath = open?.path;
  useEffect(() => { if (openedPath) loadVersions(openedPath); else setVersions([]); }, [openedPath, loadVersions]);
  async function restoreVersion(id: string) {
    if (!open || !id) return;
    setError(''); setNote('');
    try {
      const v = await api<{ content: string; at: string; by: string | null }>('GET', `/servers/${server.id}/files/versions/${id}`);
      setOpen((o) => (o ? { ...o, value: v.content } : o));
      setNote(tx('files-tab.loadedVersionFromSaved', { value: new Date(v.at).toLocaleString(), value2: v.by ? ` ${tx('files-tab.savedOver', { by: v.by })}` : '' }));
    } catch (e) { setError((e as Error).message); }
  }

  // search by name below the current folder (or the whole server from the root)
  const find = url.get('find') ?? '';
  const [findAgain, setFindAgain] = useState(0);
  function runSearch(text: string) {
    const query = text.trim();
    if (query.length < 2) return url.close('find');
    if (query === find) setFindAgain((n) => n + 1);
    else if (find) url.set({ find: query });
    else url.open({ find: query });
  }
  useEffect(() => {
    setFound(null);
    if (find.length < 2) return;
    let live = true;
    setSearching(true); setError('');
    api<{ matches: FoundRow[]; truncated: boolean; folders: number }>('GET', `/servers/${server.id}/files/search?q=${q(find)}${dir ? `&path=${q(dir)}` : ''}`)
      .then((r) => { if (live) setFound({ query: find, ...r }); })
      .catch((e) => { if (live) setError((e as Error).message); })
      .finally(() => { if (live) setSearching(false); });
    return () => { live = false; setSearching(false); };
  }, [find, findAgain, dir, server.id]);

  // image preview: fetched with the session cookie and shown from a blob, so nothing is cached under a guessable URL
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview?.url]);
  const previewName = url.get('preview');
  useEffect(() => {
    if (!previewName) { setPreview(null); return; }
    const name = previewName;
    let live = true;
    setPreview({ name, url: null, error: '' });
    void (async () => {
      const res = await fetch(`/api/v1/servers/${server.id}/files/download?path=${q(joinPath(dir, name))}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(tx('files-tab.couldLoadImage', { status: res.status }));
      const blob = await res.blob();
      if (live) setPreview({ name, url: URL.createObjectURL(blob), error: '' });
    })().catch((e) => { if (live) setPreview({ name, url: null, error: (e as Error).message }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewName, dir, server.id]);

  const visible = useMemo(() => sortEntries((entries ?? []).filter((e) => matchesFilter(e.name, filter)), sort), [entries, filter, sort]);
  const order = useMemo(() => visible.map((e) => e.name), [visible]);
  const byName = useMemo(() => new Map((entries ?? []).map((e) => [e.name, e])), [entries]);
  const selNames = useMemo(() => order.filter((n) => sel.has(n)), [order, sel]);
  const selSize = useMemo(() => selNames.reduce((a, n) => a + (byName.get(n)?.type === 'file' ? byName.get(n)?.size ?? 0 : 0), 0), [selNames, byName]);

  const navigate = (p: string) => { setOpen(null); url.set({ path: p || null, open: null, preview: null, find: null }); };
  const nav = { back: () => window.history.back(), forward: () => window.history.forward() };

  // ───────── running things ─────────
  async function run(f: () => Promise<string | void>) {
    setBusy(true); setError(''); setNote('');
    try { const done = await f(); if (done) setNote(done); } catch (e) { setError((e as Error).message); } finally { setBusy(false); await reload(); }
  }
  async function runJob<T>(label: string, start: () => Promise<{ jobId: string }>): Promise<T> {
    setTask({ label, progress: 0 });
    try {
      const { jobId } = await start();
      for (;;) {
        await sleep(350);
        const j = await api<Job>('GET', `/servers/${server.id}/files/jobs/${jobId}`);
        setTask({ label, progress: j.progress });
        if (j.status === 'running') continue;
        if (j.status === 'failed') throw new Error(j.error || `${label} failed`);
        return j.result as T;
      }
    } finally { setTask(null); }
  }
  const failedNote = (failed: Array<{ path: string; error: string }>) => failed.length ? tx('files-tab.couldHandled', { plural: plural(failed.length, 'item'), failed: failed.slice(0, 3).map((f) => `${f.path.split('/').pop()} (${f.error})`).join('; '), value: failed.length > 3 ? '…' : '' }) : '';

  const paths = (names: string[], base = dir) => names.map((n) => joinPath(base, n));
  const askName = (title: string, label: string, initial: string, confirm: string, onSubmit: (v: string) => void, validate: (v: string) => string | null = validEntryName) => setDlg({ k: 'prompt', title, label, initial, confirm, validate, onSubmit });

  const newFile = () => askName(tx('files-tab.newFile'), tx('files-tab.fileName'), '', tx('common.create'), (n) => void run(async () => { await api('PUT', `/servers/${server.id}/files/content?path=${q(joinPath(dir, n))}`, { content: '' }); setSel(new Set([n])); return tx('files-tab.created', { n }); }));
  const newFolder = () => askName(tx('files-tab.newFolder'), tx('files-tab.folderName'), '', tx('common.create'), (n) => void run(async () => { await api('POST', `/servers/${server.id}/files/mkdir`, { path: joinPath(dir, n) }); setSel(new Set([n])); return tx('files-tab.created2', { n }); }));
  const rename = (name: string) => mayEdit && askName(tx('files-tab.rename'), tx('files-tab.newName'), name, tx('files-tab.rename'), (n) => { if (n !== name) void run(async () => { await api('POST', `/servers/${server.id}/files/rename`, { from: joinPath(dir, name), to: joinPath(dir, n) }); setSel(new Set([n])); return tx('files-tab.renamed', { n }); }); });
  const del = (names: string[]) => mayDelete && setDlg({
    k: 'confirm', title: names.length === 1 ? tx('files-tab.delete', { names: names[0] }) : tx('files-tab.delete2', { plural: plural(names.length, 'item') }), confirm: tx('common.delete'), danger: true,
    body: (<><p>{tx('files-tab.cannotUndone')}{names.some((n) => byName.get(n)?.type === 'dir') ? ` ${tx('files-tab.foldersDeletedEverythingThem')}` : ''}</p>
      {names.length > 1 && <ul className="max-h-40 overflow-auto rounded-md bg-surface-2 p-2 text-xs">{names.slice(0, 50).map((n) => <li key={n} className="truncate">{n}</li>)}{names.length > 50 && <li>{tx('files-tab.more', { value: names.length - 50 })}</li>}</ul>}</>),
    onConfirm: () => void run(async () => {
      const r = await api<{ deleted: number; failed: Array<{ path: string; error: string }> }>('POST', `/servers/${server.id}/files/delete`, { paths: paths(names) });
      setSel(new Set());
      if (r.failed.length) setError(failedNote(r.failed));
      return r.deleted ? tx('files-tab.deleted', { plural: plural(r.deleted, 'item') }) : undefined;
    }),
  });
  const moveTo = (names: string[], from: string, dest: string) => {
    if (!mayEdit) return;
    if (movesIntoItself(from, names, dest)) return setError(tx('files-tab.folderCannotMovedInto'));
    if (dest === from) return;
    void run(async () => {
      const r = await api<{ moved: number; failed: Array<{ path: string; error: string }> }>('POST', `/servers/${server.id}/files/move`, { paths: paths(names, from), dest });
      setSel(new Set());
      if (r.failed.length) setError(failedNote(r.failed));
      return r.moved ? tx('files-tab.moved', { plural: plural(r.moved, 'item'), dest }) : undefined;
    });
  };
  const copyInto = (names: string[], from: string, dest: string, label = tx('files-tab.copying')) => void run(async () => {
    const r = await runJob<{ paths: string[] }>(label, () => api('POST', `/servers/${server.id}/files/copy`, { paths: paths(names, from), dest }));
    if (dest === dir) setSel(new Set(r.paths.map((p) => p.split('/').pop() ?? p)));
    return tx('files-tab.copied', { plural: plural(r.paths.length, 'item') });
  });
  const zip = (names: string[]) => askName(tx('files-tab.createZip'), tx('files-tab.archiveName'), defaultZipName(names, dir), tx('files-tab.createZip'), (n) => void run(async () => {
    const name = ensureZipName(n);
    await runJob(tx('files-tab.zipping'), () => api('POST', `/servers/${server.id}/files/zip`, { paths: paths(names), dest: joinPath(dir, name) }));
    setSel(new Set([name]));
    return tx('files-tab.created3', { name });
  }), (v) => validEntryName(v));
  const extract = (name: string, intoFolder: boolean, overwrite = false): void => {
    const dest = intoFolder ? joinPath(dir, archiveStem(name)) : dir;
    void run(async () => {
      try {
        const r = await runJob<{ files: number; dirs: number; skipped: number }>(tx('files-tab.extracting'), () => api('POST', `/servers/${server.id}/files/extract`, { path: joinPath(dir, name), dest, overwrite }));
        return tx('files-tab.extracted', { plural: plural(r.files, 'file'), value: r.skipped ? ` ${tx('files-tab.skippedLinksUnsafePaths', { skipped: r.skipped })}` : '', dest });
      } catch (e) {
        if (!overwrite && /already exist/i.test((e as Error).message)) {
          setDlg({ k: 'confirm', title: tx('files-tab.replaceExistingFiles'), confirm: tx('files-tab.replace'), danger: true, body: <p>{(e as Error).message.replace(/^.*?: /, '')}</p>, onConfirm: () => extract(name, intoFolder, true) });
          return;
        }
        throw e;
      }
    });
  };
  const paste = (into = dir) => {
    if (!clip || !mayEdit) return;
    if (clip.mode === 'cut') { moveTo(clip.names, clip.dir, into); setClip(null); }
    else copyInto(clip.names, clip.dir, into);
  };
  const duplicate = (names: string[]) => copyInto(names, dir, dir, tx('files-tab.duplicating'));

  const hrefFor = (names: string[]) => {
    const one = names.length === 1 ? byName.get(names[0] ?? '') : undefined;
    if (one && one.type === 'file') return `/api/v1/servers/${server.id}/files/download?path=${q(joinPath(dir, one.name))}`;
    const label = names.length === 1 ? names[0] : dir.split('/').pop() || 'files';
    return `/api/v1/servers/${server.id}/files/download-zip?${paths(names).map((p) => `path=${q(p)}`).join('&')}&name=${q(label ?? 'files')}`;
  };
  const download = (names: string[]) => {
    if (names.length > 200) return setError(tx('files-tab.selectMost200Items'));
    const a = document.createElement('a'); a.href = hrefFor(names); a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  };

  // ───────── uploads ─────────
  async function doUpload(files: DroppedFile[], dirs: string[], into: string) {
    if (files.length === 0 && dirs.length === 0) return;
    setBusy(true); setError(''); setNote('');
    let ok = 0;
    try {
      for (const d of dirs) await api('POST', `/servers/${server.id}/files/mkdir`, { path: joinPath(into, d) });
      for (let i = 0; i < files.length; i++) {
        const f = files[i]; if (!f) continue;
        setUploading({ done: i, total: files.length, current: f.rel, pct: 0 });
        await uploadWithProgress(`/servers/${server.id}/files/upload?path=${q(joinPath(into, f.rel))}`, f.file, (l, t) => setUploading({ done: i, total: files.length, current: f.rel, pct: t ? Math.round((l / t) * 100) : 0 }));
        ok++;
      }
      setNote(tx('files-tab.uploaded', { plural: plural(ok, 'file'), value: into ? ` ${tx('files-tab.to', { into })}` : '' }));
    } catch (e) { setError(`${(e as Error).message}${ok ? ` ${tx('files-tab.uploadedBefore', { ok, files: files.length })}` : ''}`); } finally { setUploading(null); setBusy(false); await reload(); }
  }
  const startUpload = (files: DroppedFile[], dirs: string[], into = dir) => {
    if (!mayEdit) return;
    const clash = into === dir ? files.filter((f) => !f.rel.includes('/') && byName.has(f.rel)).map((f) => f.rel) : [];
    if (clash.length === 0) return void doUpload(files, dirs, into);
    setDlg({ k: 'confirm', title: tx('files-tab.replaceExistingFiles'), confirm: tx('files-tab.replace'), danger: true, body: <p>{clash.length === 1 ? tx('files-tab.alreadyExistsHere', { clash: clash[0] }) : tx('files-tab.theseFilesAlreadyExist', { clash: clash.length, clash2: clash.slice(0, 3).join(', ') })} {tx('files-tab.uploadingReplacesThem')}</p>, onConfirm: () => void doUpload(files, dirs, into) });
  };
  const pickedFiles = (list: FileList | null, folder = false) => {
    const fs = [...(list ?? [])];
    if (fs.length === 0) return;
    const rels = fs.map((f) => ({ file: f, rel: folder ? (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name : f.name }));
    const dirs = new Set<string>();
    for (const r of rels) { const parts = r.rel.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/')); }
    startUpload(rels, [...dirs].sort());
  };

  // ───────── selection, opening ─────────
  const select = (name: string, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    const r = clickSelection(order, sel, anchor, name, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
    setSel(r.selected); setAnchor(r.anchor); setCursor(name);
  };
  const edit = (name: string) => { url.open({ open: name, preview: null }); };
  // the editor is closed on the way, so that it reads the file again if a copy is restored over it
  const showCopies = async () => {
    if (dirty && !(await ask({ title: tx('files-tab.discardUnsavedChanges'), body: tx('files-tab.changesYouMadeEditor'), confirm: tx('files-tab.discard'), danger: true }))) return;
    setNote(''); setError('');
    url.open({ copies: '1', open: null, preview: null });
  };
  const closeEditor = async () => {
    if (dirty && !(await ask({ title: tx('files-tab.discardUnsavedChanges'), body: tx('files-tab.changesYouMadeEditor'), confirm: tx('files-tab.discard'), danger: true }))) return;
    url.close('open');
  };
  const openEntry = (e: FileEntry) => {
    if (e.type === 'dir') return navigate(joinPath(dir, e.name));
    if (isArchiveName(e.name)) return extract(e.name, true);
    if (looksEditable(e)) return edit(e.name);
    if (e.type === 'file' && canPreview(e.name, e.size)) return url.open({ preview: e.name, open: null });
    if (e.type === 'file') download([e.name]);
  };
  async function save() {
    if (!open) return;
    if (errorCount > 0 && !(await ask({ title: tx('files-tab.saveWith', { errors: plural(errorCount, 'syntaxError') }), body: tx('files-tab.hasMistakeServerMay', { path: open.path, line: issues.find((i) => i.severity === 'error')?.line, message: issues.find((i) => i.severity === 'error')?.message }), confirm: tx('files-tab.saveAnyway'), danger: true }))) return;
    await store(open);
  }
  /** The file as the server has it now; null when it is gone. */
  const serverCopy = (path: string) => api<NonNullable<Conflict['theirs']>>('GET', `/servers/${server.id}/files/content?path=${q(path)}`).catch((e: { status?: number }) => { if (e.status === 404) return null; throw e; });
  const saved = async (file: Opened, sha256?: string) => {
    setOpen((o) => (o?.path === file.path ? { ...o, original: file.value, sha256 } : o));
    loadVersions(file.path);
    setNote(server.state === 'RUNNING' ? tx('files-tab.savedRunningServerMay', { path: file.path }) : tx('files-tab.saved', { path: file.path }));
    await reload();
  };
  /** Saves only over the text that was opened. `over` is the newer copy the user has chosen to replace. */
  async function store(file: Opened, over?: Conflict) {
    const expected = over ? over.theirs?.sha256 : file.sha256;
    const base = over ? over.theirs?.content : file.original;
    const changed = (now: Conflict['theirs']) => !now || now.binary || now.content !== base;
    setBusy(true); setError(''); setNote(''); setConflict(null);
    try {
      // without a checksum (old daemon, or the file was deleted) the only check is reading it again first
      if (!expected && !(over && !over.theirs)) {
        const now = await serverCopy(file.path);
        if (now && !now.binary && now.content === file.value) return await saved(file, now.sha256);
        if (changed(now)) return setConflict({ path: file.path, theirs: now });
      }
      try {
        const r = await api<{ sha256?: string }>('PUT', `/servers/${server.id}/files/content?path=${q(file.path)}`, { content: file.value, ...(expected ? { expectedSha256: expected } : {}) });
        await saved(file, r.sha256);
      } catch (e) {
        // 409 has other causes too (a detached disk), so only a file that really differs counts as a conflict
        const status = (e as { status?: number }).status;
        if (!expected || (status !== 409 && status !== 404)) throw e;
        const now = await serverCopy(file.path);
        if (now && !now.binary && now.content === file.value) return await saved(file, now.sha256);
        if (!changed(now)) throw e;
        setConflict({ path: file.path, theirs: now });
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  function loadTheirs(c: Conflict) {
    const t = c.theirs; if (!t || t.binary) return;
    setConflict(null); setNote('');
    setOpen((o) => (o?.path === c.path ? { ...o, original: t.content, value: t.content, sha256: t.sha256 } : o));
    loadVersions(c.path);
  }

  // ───────── menus ─────────
  /** Menu entries that change files are left out for somebody who may only read them. */
  const allowedItems = (items: MenuItem[]) => {
    const writes = new Set<unknown>([FilePlus, FolderPlus, Upload, ClipboardPaste, PackageOpen, Pencil, Archive, Scissors, CopyPlus]);
    const kept = items.filter((i) => ('separator' in i ? true : i.icon === Trash2 ? mayDelete : mayEdit || i.label === 'Edit' || !writes.has(i.icon)));
    return kept.filter((i, n) => !('separator' in i) || (n > 0 && n < kept.length - 1 && !('separator' in kept[n - 1]!)));
  };

  const menuItems = (names: string[]): MenuItem[] => {
    const es = names.map((n) => byName.get(n)).filter((e): e is FileEntry => !!e);
    const one = es.length === 1 ? es[0] : undefined;
    const readOnlyLink = es.some((e) => e.type === 'symlink' || e.type === 'other');
    if (names.length === 0) {
      return [
        { label: tx('files-tab.newFile'), icon: FilePlus, onSelect: newFile }, { label: tx('files-tab.newFolder'), icon: FolderPlus, onSelect: newFolder },
        { label: tx('files-tab.uploadFiles'), icon: Upload, onSelect: () => fileInput.current?.click() }, { label: tx('files-tab.uploadFolder'), icon: Upload, onSelect: () => folderInput.current?.click() },
        { separator: true },
        { label: tx('files-tab.paste'), icon: ClipboardPaste, hint: 'Ctrl+V', disabled: !clip, onSelect: () => paste() },
        { label: tx('files-tab.selectAll'), hint: 'Ctrl+A', disabled: order.length === 0, onSelect: () => setSel(new Set(order)) },
        { separator: true },
        { label: tx('files-tab.refresh'), icon: RefreshCw, onSelect: () => void reload() },
      ];
    }
    const items: MenuItem[] = [];
    if (one) {
      if (one.type === 'dir') items.push({ label: 'Open', icon: FolderOpen, onSelect: () => openEntry(one) });
      else if (isArchiveName(one.name)) items.push({ label: 'Extract here', icon: PackageOpen, onSelect: () => extract(one.name, false) }, { label: `Extract to “${archiveStem(one.name)}/”`, icon: PackageOpen, onSelect: () => extract(one.name, true) });
      else if (looksEditable(one)) items.push({ label: 'Edit', icon: Pencil, onSelect: () => edit(one.name) });
    }
    if (one?.type === 'dir' && clip) items.push({ label: `Paste into “${one.name}”`, icon: ClipboardPaste, onSelect: () => paste(joinPath(dir, one.name)) });
    if (items.length) items.push({ separator: true });
    items.push(
      { label: es.length === 1 && es[0]?.type === 'file' ? 'Download' : 'Download as zip', icon: Download, disabled: readOnlyLink, onSelect: () => download(names) },
      { label: 'Create zip…', icon: Archive, disabled: readOnlyLink, onSelect: () => zip(names) },
      { separator: true },
      { label: 'Cut', icon: Scissors, hint: 'Ctrl+X', onSelect: () => { setClip({ mode: 'cut', dir, names }); setNote(tx('files-tab.readyMoveOpenDestination', { plural: plural(names.length, 'item') })); } },
      { label: 'Copy', icon: Copy, hint: 'Ctrl+C', disabled: readOnlyLink, onSelect: () => { setClip({ mode: 'copy', dir, names }); setNote(tx('files-tab.copiedOpenDestinationPaste', { plural: plural(names.length, 'item') })); } },
      { label: 'Duplicate', icon: CopyPlus, disabled: readOnlyLink, onSelect: () => duplicate(names) },
    );
    if (one) items.push({ label: 'Rename', icon: Pencil, hint: 'F2', onSelect: () => rename(one.name) });
    items.push({ separator: true }, { label: names.length === 1 ? 'Delete' : `Delete ${names.length} items`, icon: Trash2, hint: 'Del', danger: true, onSelect: () => del(names) });
    return items;
  };
  const showMenu = (x: number, y: number, names: string[]) => setMenu({ x, y, names });
  const rowContext = (e: React.MouseEvent, name: string) => {
    e.preventDefault(); e.stopPropagation();
    let names = selNames;
    if (!sel.has(name)) { names = [name]; setSel(new Set([name])); setAnchor(name); }
    setCursor(name);
    showMenu(e.clientX, e.clientY, names);
  };

  // ───────── keyboard ─────────
  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [role="dialog"], [role="menu"]') && t !== listRef.current) return;
    const mod = e.ctrlKey || e.metaKey;
    const at = cursor ? order.indexOf(cursor) : -1;
    const go = (to: number) => {
      const name = order[Math.max(0, Math.min(order.length - 1, to))]; if (!name) return;
      e.preventDefault();
      if (e.shiftKey) { const r = clickSelection(order, sel, anchor ?? cursor ?? name, name, { ctrl: false, shift: true }); setSel(r.selected); setAnchor(anchor ?? cursor ?? name); }
      else if (!mod) { setSel(new Set([name])); setAnchor(name); }
      setCursor(name);
    };
    const target = sel.size ? selNames : cursor ? [cursor] : [];
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? 0 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(order.length - 1);
    else if (e.key === 'Enter' && cursor) { e.preventDefault(); const en = byName.get(cursor); if (en) openEntry(en); }
    else if (e.key === 'F2' && target.length === 1) { e.preventDefault(); rename(target[0] ?? ''); }
    else if (e.key === 'Delete' && target.length) { e.preventDefault(); del(target); }
    else if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) { if (dir) { e.preventDefault(); navigate(parentPath(dir)); } }
    else if (e.key === 'Escape') { setSel(new Set()); setMenu(null); }
    else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSel(new Set(order)); }
    else if (mod && e.key.toLowerCase() === 'c' && target.length) { e.preventDefault(); setClip({ mode: 'copy', dir, names: target }); setNote(`${plural(target.length, 'item')} copied`); }
    else if (mod && e.key.toLowerCase() === 'x' && target.length) { e.preventDefault(); setClip({ mode: 'cut', dir, names: target }); setNote(tx('files-tab.readyMove', { plural: plural(target.length, 'item') })); }
    else if (mod && e.key.toLowerCase() === 'v' && clip) { e.preventDefault(); paste(); }
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); filterRef.current?.focus(); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const row = cursor ? listRef.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(cursor)}"]`) : null;
      const r = row?.getBoundingClientRect() ?? listRef.current?.getBoundingClientRect();
      if (r) showMenu(r.left + 24, r.bottom - 4, target);
    }
  };
  useEffect(() => { if (cursor) listRef.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: 'nearest' }); }, [cursor]);

  // ───────── drag and drop ─────────
  const internalDrag = (e: React.DragEvent) => [...e.dataTransfer.types].includes(MIME);
  const osDrag = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dropOn = async (e: React.DragEvent, into: string) => {
    e.preventDefault(); e.stopPropagation(); setDropTarget(null); setFileDrag(false); dragDepth.current = 0;
    if (internalDrag(e)) {
      try { const d = JSON.parse(e.dataTransfer.getData(MIME)) as { dir: string; names: string[] }; if (!mayEdit) return; if (e.altKey) copyInto(d.names, d.dir, into); else moveTo(d.names, d.dir, into); } catch { /* not ours */ }
    } else if (osDrag(e)) {
      const { files, dirs } = await collectDropped(e.dataTransfer);
      startUpload(files, dirs, into);
    }
  };
  const folderDropProps = (into: string) => ({
    onDragOver: (e: React.DragEvent) => { if (internalDrag(e) || osDrag(e)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = internalDrag(e) && !e.altKey ? 'move' : 'copy'; setDropTarget(into); } },
    onDragLeave: () => setDropTarget((t) => (t === into ? null : t)),
    onDrop: (e: React.DragEvent) => void dropOn(e, into),
  });

  const crumbs = breadcrumbs(dir);
  const sortMark = (k: Sort['key']) => (sort.key === k ? (sort.dir === 'asc' ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />) : null);
  const total = entries?.length ?? 0;

  if (url.get('copies')) return <FileCopies server={server} onChanged={() => void reload()} />;

  return (
    <div className="space-y-3">
      <Card className="space-y-3 p-4">
        {/* navigation + actions */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5" role="group" aria-label={tx('files-tab.history')}>
            <Button size="icon" variant="ghost" aria-label={tx('files-tab.back')} title={tx('files-tab.backMouseBackButton')} onClick={nav.back}><ArrowLeft size={16} /></Button>
            <Button size="icon" variant="ghost" aria-label={tx('files-tab.forward')} title={tx('files-tab.forwardMouseForwardButton')} onClick={nav.forward}><ArrowRight size={16} /></Button>
            <Button size="icon" variant="ghost" aria-label={tx('files-tab.upOneFolder')} title={tx('files-tab.upOneFolderBackspace')} disabled={!dir} onClick={() => navigate(parentPath(dir))}><ArrowUp size={16} /></Button>
          </div>
          <nav aria-label={tx('files-tab.currentFolder')} className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-sm">
            {crumbs.map((c, i) => (
              <span key={c.path} className="flex items-center gap-0.5">
                {i > 0 && <ChevronRight size={14} className="text-muted" aria-hidden />}
                <button type="button" aria-current={i === crumbs.length - 1 ? 'page' : undefined} {...folderDropProps(c.path)}
                  className={cn('rounded px-1.5 py-0.5 hover:bg-surface-2', i === crumbs.length - 1 ? 'font-medium' : 'text-muted hover:text-fg', dropTarget === c.path && 'bg-accent/20 text-fg ring-1 ring-accent')}
                  onClick={() => navigate(c.path)}>{c.name}</button>
              </span>
            ))}
          </nav>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
            <input ref={filterRef} type="search" aria-label={tx('files-tab.filterFolder')} placeholder={tx('files-tab.filter')} value={filter} onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { setFilter(''); listRef.current?.focus(); } else if (e.key === 'ArrowDown') { e.preventDefault(); listRef.current?.focus(); } }}
              className="h-9 w-40 rounded-md border border-border bg-surface pl-8 pr-2 text-sm focus:w-56 sm:transition-[width]" />
          </div>
          <form className="flex items-center gap-1" role="search" onSubmit={(e) => { e.preventDefault(); runSearch(new FormData(e.currentTarget).get('q') as string ?? ''); }}>
            <input name="q" type="search" aria-label={tx('files-tab.findFilesName')} placeholder={dir ? tx('files-tab.findFolder') : tx('files-tab.findServer')} minLength={2} maxLength={100}
              onChange={(e) => { if (!e.target.value) setFound(null); }}
              className="h-9 w-44 rounded-md border border-border bg-surface px-2 text-sm" />
            <Button size="sm" variant="secondary" type="submit" disabled={searching}>{searching ? tx('files-tab.searching') : tx('files-tab.find')}</Button>
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {mayEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={newFile}><FilePlus size={14} aria-hidden />{tx('files-tab.newFile')}</Button>}
          {mayEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={newFolder}><FolderPlus size={14} aria-hidden />{tx('files-tab.newFolder')}</Button>}
          {mayEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={14} aria-hidden />{tx('files-tab.upload')}</Button>}
          {mayEdit && onImport && <Button size="sm" variant="secondary" disabled={busy} onClick={onImport}><PackageOpen size={14} aria-hidden />{tx('files-tab.importExistingServer')}</Button>}
          {mayEdit && <Button size="sm" variant="ghost" disabled={!clip || busy} onClick={() => paste()} title={clip ? `${clip.mode === 'cut' ? tx('files-tab.move') : tx('files-tab.copy')} ${plural(clip.names.length, 'item')} here` : tx('files-tab.nothingCopied')}><ClipboardPaste size={14} aria-hidden />{tx('files-tab.paste2', { value: clip ? ` (${clip.names.length})` : '' })}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void showCopies()}><History size={14} aria-hidden />{tx('copies.button')}</Button>
          <Button size="icon" variant="ghost" aria-label={tx('files-tab.refresh')} title={tx('files-tab.refresh')} onClick={() => void reload()}><RefreshCw size={14} /></Button>
          <input ref={fileInput} type="file" multiple className="sr-only" aria-label={tx('files-tab.uploadFiles2')} tabIndex={-1} onChange={(e) => { pickedFiles(e.target.files); e.target.value = ''; }} />
          <input ref={folderInput} type="file" className="sr-only" aria-label={tx('files-tab.uploadFolder2')} tabIndex={-1} onChange={(e) => { pickedFiles(e.target.files, true); e.target.value = ''; }}
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} />
        </div>

        {/* selection bar */}
        {/* fixed height, never wrapping: a bar that grows on the first click moves the rows, and the second click of a
            double-click then lands on the file above (which downloads if it can't be edited) */}
        <div className="@container h-12">
        {selNames.length > 0 ? (
          <div className="flex h-full items-center gap-1.5 overflow-x-auto rounded-lg border border-accent/30 bg-accent/10 px-3 [&>button]:shrink-0" role="toolbar" aria-label={tx('files-tab.selectedItems')}>
            <span className="mr-1 min-w-0 truncate text-sm font-medium" aria-live="polite">{tx('files-tab.selected', { plural: plural(selNames.length, 'item'), value: selSize ? ` · ${formatBytes(selSize)}` : '' })}</span>
            <Button size="sm" variant="secondary" onClick={() => download(selNames)} aria-label={tx('files-tab.download')} title={tx('files-tab.download')}><Download size={14} aria-hidden /><span className="hidden @3xl:inline">{tx('files-tab.download')}</span></Button>
            {mayEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={() => zip(selNames)} aria-label={tx('files-tab.zip')} title={tx('files-tab.zip')}><Archive size={14} aria-hidden /><span className="hidden @3xl:inline">{tx('files-tab.zip')}</span></Button>}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setClip({ mode: 'copy', dir, names: selNames }); setNote(tx('files-tab.copiedOpenDestinationPaste', { plural: plural(selNames.length, 'item') })); }} aria-label={tx('files-tab.copy')} title={tx('files-tab.copy')}><Copy size={14} aria-hidden /><span className="hidden @3xl:inline">{tx('files-tab.copy')}</span></Button>
            {mayEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setClip({ mode: 'cut', dir, names: selNames }); setNote(tx('files-tab.readyMoveOpenDestination', { plural: plural(selNames.length, 'item') })); }} aria-label={tx('files-tab.cut')} title={tx('files-tab.cut')}><Scissors size={14} aria-hidden /><span className="hidden @3xl:inline">{tx('files-tab.cut')}</span></Button>}
            {mayDelete && <Button size="sm" variant="danger" disabled={busy} onClick={() => del(selNames)} aria-label={tx('common.delete')} title={tx('common.delete')}><Trash2 size={14} aria-hidden /><span className="hidden @3xl:inline">{tx('common.delete')}</span></Button>}
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSel(new Set())} aria-label={tx('files-tab.clear')} title={tx('files-tab.clear')}><X size={14} aria-hidden /><span className="hidden @3xl:inline">{tx('files-tab.clear')}</span></Button>
          </div>
        ) : <p className="line-clamp-2 px-1 py-1 text-sm leading-5 text-muted">{entries === null ? tx('common.loading') : tx('files-tab.selectItemsZipCopy', { plural: plural(total, 'item'), value: filter ? ` ${tx('files-tab.shown', { visible: visible.length })}` : '' })}</p>}
        </div>

        <ErrorText>{error}</ErrorText>
        {note && <p role="status" className="text-sm text-ok">{note}</p>}
        {task && (
          <div role="status" className="space-y-1" aria-label={task.label}>
            <p className="text-sm text-muted">{task.label}… {task.progress}%</p>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(4, task.progress)}%` }} /></div>
          </div>
        )}
        {uploading && (
          <div role="status" className="space-y-1" aria-label={tx('files-tab.uploading')}>
            <p className="truncate text-sm text-muted">{tx('files-tab.uploading2', { value: uploading.done + 1, total: uploading.total, current: uploading.current, pct: uploading.pct })}</p>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-accent" style={{ width: `${Math.max(3, Math.round(((uploading.done + uploading.pct / 100) / uploading.total) * 100))}%` }} /></div>
          </div>
        )}

        {/* the list */}
        <div ref={listRef} tabIndex={0} role="grid" aria-label={tx('files-tab.files', { dir })} aria-multiselectable="true" aria-activedescendant={cursor ? `file-row-${cursor}` : undefined}
          onKeyDown={onKeyDown}
          onContextMenu={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).closest('[data-empty-area]')) { e.preventDefault(); setSel(new Set()); showMenu(e.clientX, e.clientY, []); } }}
          onClick={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).closest('[data-empty-area]')) setSel(new Set()); }}
          onDragEnter={(e) => { if (osDrag(e)) { dragDepth.current++; setFileDrag(true); } }}
          onDragLeave={(e) => { if (osDrag(e) && --dragDepth.current <= 0) { dragDepth.current = 0; setFileDrag(false); } }}
          onDragOver={(e) => { if (osDrag(e) || internalDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = internalDrag(e) ? 'move' : 'copy'; } }}
          onDrop={(e) => void dropOn(e, dir)}
          className={cn('relative min-h-[12rem] rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent/60', fileDrag && 'ring-2 ring-accent')}>
          {fileDrag && <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-lg bg-accent/10 text-sm font-medium text-accent">{tx('files-tab.dropUpload', { dir })}</div>}
          {entries === null ? <p className="p-3 text-sm text-muted">{tx('common.loading')}</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="w-8 py-1.5 pl-2"><input type="checkbox" aria-label={tx('files-tab.selectAll')} checked={order.length > 0 && selNames.length === order.length} ref={(el) => { if (el) el.indeterminate = selNames.length > 0 && selNames.length < order.length; }}
                      onChange={(e) => setSel(e.target.checked ? new Set(order) : new Set())} /></th>
                    {([['name', tx('files-tab.name'), ''], ['size', tx('files-tab.size'), 'hidden w-24 sm:table-cell'], ['modified', tx('files-tab.modified'), 'hidden w-28 md:table-cell']] as const).map(([k, label, cls]) => (
                      <th key={k} className={cn('font-medium', cls)} aria-sort={sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button type="button" className="inline-flex items-center gap-1 py-1.5 hover:text-fg" onClick={() => changeSort(k)}>{label}{sortMark(k)}</button></th>))}
                    <th className="w-10"><span className="sr-only">{tx('files-tab.actions')}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {dir && (
                    <tr {...folderDropProps(parentPath(dir))} className={cn(dropTarget === parentPath(dir) && 'bg-accent/15')}>
                      <td />
                      <td colSpan={4} className="py-1.5"><button type="button" className="flex items-center gap-2 text-muted hover:text-fg" onClick={() => navigate(parentPath(dir))}><Folder size={16} aria-hidden />..</button></td>
                    </tr>
                  )}
                  {visible.map((e) => {
                    const path = joinPath(dir, e.name);
                    const selected = sel.has(e.name);
                    const cut = clip?.mode === 'cut' && clip.dir === dir && clip.names.includes(e.name);
                    return (
                      <tr key={e.name} id={`file-row-${e.name}`} data-name={e.name} role="row" aria-selected={selected} draggable
                        onClick={(ev) => { ev.stopPropagation(); if (matchMedia('(pointer: coarse)').matches && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && sel.size === 0) openEntry(e); else select(e.name, ev); listRef.current?.focus({ preventScroll: true }); }}
                        onDoubleClick={() => openEntry(e)}
                        onContextMenu={(ev) => rowContext(ev, e.name)}
                        onDragStart={(ev) => {
                          const names = selected ? selNames : [e.name];
                          if (!selected) { setSel(new Set([e.name])); setAnchor(e.name); }
                          ev.dataTransfer.setData(MIME, JSON.stringify({ dir, names }));
                          ev.dataTransfer.setData('text/plain', names.join('\n'));
                          ev.dataTransfer.effectAllowed = 'copyMove';
                        }}
                        {...(e.type === 'dir' ? folderDropProps(path) : {})}
                        className={cn('group cursor-default select-none', selected ? 'bg-accent/15' : 'hover:bg-surface-2/60', cursor === e.name && 'outline outline-1 -outline-offset-1 outline-accent/50', cut && 'opacity-50', dropTarget === path && 'bg-accent/25 ring-1 ring-accent')}>
                        <td className="py-1.5 pl-2" onClick={(ev) => ev.stopPropagation()}>
                          <input type="checkbox" aria-label={tx('files-tab.select', { name: e.name })} checked={selected}
                            className={cn(!selected && 'opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(pointer:coarse)]:opacity-100')}
                            onChange={() => { const n = new Set(sel); if (n.has(e.name)) n.delete(e.name); else n.add(e.name); setSel(n); setAnchor(e.name); setCursor(e.name); }} />
                        </td>
                        <td className="py-1.5">
                          <span className="flex items-center gap-2"><KindIcon e={e} /><span className="truncate" title={e.name}>{e.name}</span>
                            {e.type === 'symlink' && <span className="rounded bg-surface-2 px-1.5 text-[10px] text-muted" title={tx('files-tab.symbolicLinksListedBut')}>{tx('files-tab.link')}</span>}</span>
                        </td>
                        <td className="hidden text-muted tabular-nums sm:table-cell">{e.type === 'file' ? formatBytes(e.size) : '—'}</td>
                        <td className="hidden text-muted md:table-cell" title={new Date(e.modified).toLocaleString()}>{timeAgo(e.modified)}</td>
                        <td className="text-right" onClick={(ev) => ev.stopPropagation()}>
                          <Button size="icon" variant="ghost" aria-label={tx('files-tab.actions2', { name: e.name })} aria-haspopup="menu" className="opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(pointer:coarse)]:opacity-100"
                            onClick={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); const names = selected ? selNames : [e.name]; if (!selected) { setSel(new Set([e.name])); setAnchor(e.name); } setCursor(e.name); showMenu(r.right - 8, r.bottom, names); }}><MoreHorizontal size={16} /></Button>
                        </td>
                      </tr>
                    );
                  })}
                  {visible.length === 0 && (
                    <tr data-empty-area><td colSpan={5} className="py-10 text-center text-muted" data-empty-area>
                      {total === 0 ? <>{tx('files-tab.folderEmpty')}<br /><span className="text-xs">{tx('files-tab.dropFilesHereUpload')}</span></> : tx('files-tab.noItemsMatch', { filter })}
                    </td></tr>
                  )}
                </tbody>
              </table>
              <div data-empty-area className="h-16" />
            </div>
          )}
        </div>

        <p className="text-xs text-muted" aria-live="polite">{tx('files-tab.rightClickActionsCtrl')}</p>
        {server.state === 'RUNNING' && <p className="text-xs text-muted">{tx('files-tab.serverRunningFilesHolds')}</p>}
      </Card>

      {found && (
        <Card className="space-y-2 p-4" aria-label={tx('files-tab.searchResults')} data-testid="search-results">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{found.matches.length === 0 ? tx('files-tab.nothingNamed', { query: found.query }) : tx('files-tab.for', { plural: plural(found.matches.length, 'match'), query: found.query })}{dir ? ` in ${dir}` : ''}</h3>
            <Button size="sm" variant="ghost" onClick={() => url.close('find')}>{tx('files-tab.clear')}</Button>
          </div>
          {found.matches.length > 0 && (
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border text-sm">
              {found.matches.map((m) => {
                const parent = m.path.includes('/') ? m.path.slice(0, m.path.lastIndexOf('/')) : '';
                return (
                  <li key={m.path}>
                    <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface-2"
                      onClick={() => navigate(m.type === 'dir' ? m.path : parent)}>
                      {m.type === 'dir' ? <Folder size={14} className="shrink-0 text-accent" aria-hidden /> : <FileIcon size={14} className="shrink-0 text-muted" aria-hidden />}
                      <span className="min-w-0 flex-1 truncate font-mono">{m.path}</span>
                      {m.type === 'file' && <span className="shrink-0 text-xs text-muted">{formatBytes(m.size)}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {found.truncated && <p className="text-xs text-warn">{tx('files-tab.stoppedEarlyAfterFolders', { folders: found.folders, matches: found.matches.length })}</p>}
        </Card>
      )}

      {preview && (
        <Card className="space-y-3 p-4" aria-label={tx('files-tab.preview', { name: preview.name })} data-testid="image-preview">
          <div className="flex items-center justify-between gap-2">
            <h3 className="truncate font-mono text-sm">{joinPath(dir, preview.name)}</h3>
            <div className="flex gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => download([preview.name])}><Download size={14} aria-hidden />{tx('files-tab.download')}</Button>
              <Button size="sm" variant="ghost" onClick={() => url.close('preview')}>{tx('files-tab.close')}</Button>
            </div>
          </div>
          {preview.error ? <ErrorText>{preview.error}</ErrorText>
            : preview.url ? <div className="grid max-h-[28rem] place-items-center overflow-auto rounded-md border border-border bg-[repeating-conic-gradient(var(--surface-2)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview.url} alt={preview.name} className="max-h-[26rem] max-w-full object-contain [image-rendering:auto]" />
              </div>
            : <p className="text-sm text-muted">{tx('common.loading')}</p>}
        </Card>
      )}

      {open && (
        <Card className="space-y-3 p-4" aria-label={tx('files-tab.editing', { path: open.path })}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="truncate font-mono text-sm">{open.path}{dirty && <span className="ml-2 text-xs text-warn">{tx('files-tab.unsaved')}</span>}</h3>
            <div className="flex flex-wrap items-center gap-1.5">
              {versions.length > 0 && (
                <select aria-label={tx('files-tab.earlierVersions')} value="" onChange={(e) => void restoreVersion(e.target.value)} className="h-8 rounded-md border border-border bg-surface px-2 text-xs">
                  <option value="">{tx('files-tab.earlierVersions2', { versions: versions.length })}</option>
                  {versions.map((v) => <option key={v.id} value={v.id}>{timeAgo(v.at)}{v.by ? ` · ${v.by}` : ''} · {formatBytes(v.size)}</option>)}
                </select>
              )}
              <Button size="sm" disabled={!mayEdit || !dirty || busy} onClick={() => void save()}>{tx('common.save')}</Button><Button size="sm" variant="ghost" onClick={closeEditor}>{tx('files-tab.close')}</Button></div>
          </div>
          {issues.length > 0 && (
            <div role="status" data-testid="editor-issues" className={cn('rounded-md border px-3 py-2 text-xs', errorCount ? 'border-danger/40 bg-danger/10 text-danger' : 'border-warn/40 bg-warn/10 text-warn')}>
              <p className="font-medium">{errorCount ? plural(errorCount, 'syntaxError') : plural(issues.length, 'warning')}{errorCount && issues.length > errorCount ? `, ${plural(issues.length - errorCount, 'warning')}` : ''}</p>
              <ul className="mt-1 space-y-0.5 font-mono">{issues.slice(0, 5).map((i, n) => <li key={n}>{tx('files-tab.line', { line: i.line, message: i.message })}</li>)}{issues.length > 5 && <li>{tx('files-tab.more2', { value: issues.length - 5 })}</li>}</ul>
            </div>
          )}
          <CodeEditor readOnly={!mayEdit} label={open.path} issues={issues} value={open.value} language={languageFor(open.path)} onChange={(v) => setOpen((o) => (o ? { ...o, value: v } : o))} onSave={() => void save()} />
          <p className="text-xs text-muted">{tx('files-tab.ctrlCmdSSaves')}</p>
        </Card>
      )}

      {open && conflict?.path === open.path && (
        <Modal title={conflict.theirs ? tx('files-tab.fileChangedTitle') : tx('files-tab.fileGoneTitle')} onClose={() => setConflict(null)}
          footer={<>
            <CancelButton onClick={() => setConflict(null)} />
            {conflict.theirs && !conflict.theirs.binary && <Button variant="secondary" onClick={() => loadTheirs(conflict)}>{tx('files-tab.loadServerVersion')}</Button>}
            <Button variant="danger" onClick={() => void store(open, conflict)}>{conflict.theirs ? tx('files-tab.overwrite') : tx('files-tab.saveAnyway')}</Button>
          </>}>
          <p className="break-words">{conflict.theirs ? tx('files-tab.fileChangedBody', { path: open.path }) : tx('files-tab.fileGoneBody', { path: open.path })}</p>
        </Modal>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} label={menu.names.length ? tx('files-tab.actionsSelectedItems') : tx('files-tab.folderActions')} items={allowedItems(menuItems(menu.names))} onClose={() => { setMenu(null); listRef.current?.focus({ preventScroll: true }); }} />}
      {dlg?.k === 'prompt' && <PromptDialog d={dlg} onClose={() => setDlg(null)} />}
      {dlg?.k === 'confirm' && (
        <Modal title={dlg.title} onClose={() => setDlg(null)} footer={<><CancelButton onClick={() => setDlg(null)} /><Button variant={dlg.danger ? 'danger' : 'primary'} data-autofocus onClick={() => { const f = dlg.onConfirm; setDlg(null); f(); }}>{dlg.confirm}</Button></>}>{dlg.body}</Modal>
      )}
    </div>
  );
}

function PromptDialog({ d, onClose }: { d: Extract<Dlg, { k: 'prompt' }>; onClose: () => void }) {
  const [v, setV] = useState(d.initial);
  const err = v ? d.validate?.(v) ?? null : null;
  const submit = () => { const t = v.trim(); if (!t || d.validate?.(t)) return; onClose(); d.onSubmit(t); };
  return (
    <Modal title={d.title} onClose={onClose} footer={<><CancelButton onClick={onClose} /><Button disabled={!v.trim() || !!err} onClick={submit}>{d.confirm}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Label htmlFor="file-prompt">{d.label}</Label>
        <Input id="file-prompt" value={v} onChange={(e) => setV(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!err} />
        {err && <p className="mt-1 text-xs text-danger" role="alert">{err}</p>}
      </form>
    </Modal>
  );
}
