import { fileKey, useBaselineStore, useFilesStore } from '@patch/client';
import { createEditor, languageOf, type Editor } from '@patch/editor';
import { useEffect, useRef, useState, type JSX } from 'react';
import { useSaveHotkey } from '../lib/useSaveHotkey.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { FileStatus } from './FileStatus.js';
import { report } from './report.js';

export interface FileEditorProps {
  hostId: string;
  path: string;
  line: number | undefined;
  tabId: string;
  focused: boolean;
}

const files = () => useFilesStore.getState();

/** One CodeMirror editor, mounted once per tab, bound to the file the client holds. */
export function FileEditor({ hostId, path, line, tabId, focused }: FileEditorProps): JSX.Element {
  const key = fileKey(hostId, path);
  const file = useFilesStore((s) => s.files[key]);
  const head = useBaselineStore((s) => s.byFile[key]);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const loaded = file?.content != null;

  const seen = useRef(false);
  useEffect(() => {
    seen.current = false;
    void files().open(hostId, path, { mounted: true });
    return () => void files().release(hostId, path);
  }, [hostId, path]);

  // The entry went (the file was deleted): read it again, which says what became of it.
  const gone = file === undefined;
  if (!gone) seen.current = true;
  useEffect(() => {
    if (gone && seen.current) void files().open(hostId, path, { mounted: true });
  }, [gone, hostId, path]);

  useEffect(() => {
    const held = files().files[key];
    if (!loaded || editor.current || !host.current || held?.content == null) return;
    editor.current = createEditor(host.current, {
      path,
      doc: held.draft ?? held.content,
      baseline: held.conflict?.content ?? useBaselineStore.getState().byFile[key] ?? null,
      ...(line !== undefined ? { line } : {}),
      onChange: (e) => files().edit(hostId, path, e.getText),
      onCursor: setCursor,
    });
    const blur = (): void => void files().save(hostId, path);
    const dom = host.current;
    dom.addEventListener('focusout', blur);
    return () => {
      dom.removeEventListener('focusout', blur);
      editor.current?.destroy();
      editor.current = null;
    };
  }, [loaded, hostId, path, key]);

  const content = file?.content;
  const dirty = file?.dirty ?? false;
  useEffect(() => {
    if (content != null && !dirty) editor.current?.setDoc(content);
  }, [content, dirty]);

  const baseline = file?.conflict ? file.conflict.content : (head ?? null);
  useEffect(() => editor.current?.setBaseline(baseline), [baseline]);

  useEffect(() => {
    if (line !== undefined) editor.current?.goToLine(line);
  }, [line]);

  const version = file?.version;
  useEffect(() => {
    if (version) report(useBaselineStore.getState().load(hostId, path));
  }, [hostId, path, version]);
  useEffect(() => {
    if (!focused) return;
    const reload = (): void => report(useBaselineStore.getState().load(hostId, path));
    reload();
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [focused, hostId, path]);

  useEffect(() => {
    if (focused) editor.current?.focus();
  }, [focused, loaded]);

  useSaveHotkey(focused && loaded, () => void files().save(hostId, path), host);

  const unsaved = file?.saveError != null || file?.conflict != null;
  useEffect(() => {
    useLayoutStore.getState().setDirty(tabId, unsaved);
    return () => useLayoutStore.getState().setDirty(tabId, false);
  }, [tabId, unsaved]);

  if (file?.error && !loaded) {
    return (
      <div className="fx-error" role="alert" data-testid="file-error">
        {file.error}
      </div>
    );
  }
  return (
    <>
      <div className="fx-cm" ref={host} data-testid="file-editor" />
      {file ? <FileStatus file={file} cursor={cursor} language={languageOf(path).label} /> : null}
    </>
  );
}
