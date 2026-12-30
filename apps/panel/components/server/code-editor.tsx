'use client';
import { useEffect, useRef } from 'react';
import type { Issue } from '@/lib/validate';
import Editor, { loader } from '@monaco-editor/react';
import { useT } from '@/components/appearance-provider';

// Served from our own origin (scripts/copy-monaco.mjs); never from a CDN.
loader.config({ paths: { vs: `/monaco/${process.env.NEXT_PUBLIC_MONACO_VERSION}/vs` } });

export interface CodeEditorProps { value: string; language: string; onChange: (v: string) => void; onSave: () => void; readOnly?: boolean; label: string; issues?: Issue[] }

export default function CodeEditor({ value, language, onChange, onSave, readOnly, label, issues = [] }: CodeEditorProps) {
  const { t } = useT();
  // Monaco keeps the command registered at mount time, so it must call through a ref to see the latest handler.
  const save = useRef(onSave);
  save.current = onSave;
  const ed = useRef<{ editor: import('monaco-editor').editor.IStandaloneCodeEditor; monaco: typeof import('monaco-editor') } | null>(null);
  const mark = (list: Issue[]) => {
    const h = ed.current; const model = h?.editor.getModel();
    if (!h || !model) return;
    h.monaco.editor.setModelMarkers(model, 'enderite', list.map((i) => ({
      startLineNumber: i.line, endLineNumber: i.line, startColumn: i.column, endColumn: model.getLineMaxColumn(Math.min(i.line, model.getLineCount())),
      message: i.message, severity: i.severity === 'error' ? h.monaco.MarkerSeverity.Error : h.monaco.MarkerSeverity.Warning,
    })));
  };
  const latest = useRef(issues); latest.current = issues;
  useEffect(() => { mark(issues); }, [issues]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="h-[28rem] overflow-hidden rounded-md border border-border" aria-label={label} role="group">
      <Editor
        value={value} language={language} theme="vs-dark" path={label}
        onChange={(v) => onChange(v ?? '')}
        onMount={(editor, monaco) => { ed.current = { editor, monaco }; mark(latest.current); editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save.current()); }}
        loading={<p className="grid h-full place-items-center text-sm text-muted">{t('code-editor.loadingEditor')}</p>}
        options={{ readOnly, minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false, wordWrap: 'on', quickSuggestions: false, suggestOnTriggerCharacters: false, wordBasedSuggestions: 'off', acceptSuggestionOnEnter: 'off', tabSize: 2, automaticLayout: true, ariaLabel: label }}
      />
    </div>
  );
}
