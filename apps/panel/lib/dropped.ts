export interface DroppedFile { file: File; rel: string }

type FsEntry = { isFile: boolean; isDirectory: boolean; name: string; file?: (ok: (f: File) => void, err: (e: unknown) => void) => void; createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, err: (e: unknown) => void) => void } };

async function walk(entry: FsEntry, prefix: string, out: DroppedFile[], dirs: Set<string>): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, err) => entry.file!(ok, err));
    out.push({ file, rel: `${prefix}${entry.name}` });
  } else if (entry.isDirectory && entry.createReader) {
    const here = `${prefix}${entry.name}`;
    dirs.add(here);
    const reader = entry.createReader();
    for (;;) { // readEntries returns at most ~100 at a time
      const batch = await new Promise<FsEntry[]>((ok, err) => reader.readEntries(ok, err));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, `${here}/`, out, dirs);
    }
  }
}

/** Files (and whole folders) from a drop event, with their paths relative to the drop target. */
export async function collectDropped(dt: DataTransfer): Promise<{ files: DroppedFile[]; dirs: string[] }> {
  const out: DroppedFile[] = []; const dirs = new Set<string>();
  const items = [...dt.items].filter((i) => i.kind === 'file');
  const entries = items.map((i) => (i as unknown as { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.() ?? null);
  if (entries.some((e) => e)) { for (const e of entries) if (e) await walk(e, '', out, dirs); }
  else for (const f of dt.files) out.push({ file: f, rel: f.name });
  return { files: out, dirs: [...dirs].sort() };
}
