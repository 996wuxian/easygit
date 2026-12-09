import { useEffect, useRef, useState } from 'react';
import type { RepositorySnapshot } from '../../services/git';
import { project, type FilePosition, type ProjectText } from '../../services/project';
import { registerPendingChangesGuard } from '../../services/pendingChanges';
import { resolvePackageImport } from './packageReferences';
import type { FileReference, PackageImport } from './referencePaths';

export interface EditorDocument {
  repository: string; file: string; original: ProjectText; draft: string; key: number;
  target?: FilePosition & { request: number }; external?: boolean; error?: string;
}
interface EditorState {
  documents: EditorDocument[]; activeFile: string | null; visible: boolean;
  loading: boolean; saving: boolean; loadError: string; confirming: boolean;
}
type Save = (path: string, file: string, revision: string, content: string) => Promise<ProjectText | null>;
const initial: EditorState = { documents: [], activeFile: null, visible: false, loading: false, saving: false, loadError: '', confirming: false };
const activeDocument = (state: EditorState) => state.documents.find(doc => doc.file === state.activeFile) ?? null;
export const isFileDirty = (doc: EditorDocument) => doc.original.content !== null && !doc.original.readOnly && doc.draft !== doc.original.content;

export function useFileEditor(snapshot: RepositorySnapshot, onSave: Save, editorDocument?: Document | null) {
  const [state, setState] = useState<EditorState>(initial);
  const current = useRef(state);
  const saveAction = useRef(onSave);
  saveAction.current = onSave;
  const sequence = useRef(0);
  const loadingFiles = useRef<{ repository: string; files: string[] } | null>(null);
  const reveal = useRef(0);
  const pending = useRef<{ promise: Promise<boolean>; resolve: (value: boolean) => void } | null>(null);
  const leaving = useRef<Promise<boolean> | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const update = (patch: Partial<EditorState>) => { current.current = { ...current.current, ...patch }; setState(current.current); };
  const anyDirty = () => current.current.documents.some(isFileDirty);
  const replace = (doc: EditorDocument) => update({ documents: current.current.documents.map(item => item.file === doc.file ? doc : item) });
  function cancelLoad() {
    sequence.current++;
    loadingFiles.current = null;
    if (current.current.loading) update({ loading: false });
  }

  async function save(): Promise<boolean> {
    const doc = activeDocument(current.current);
    if (!doc || current.current.saving || current.current.loading || doc.external || doc.original.content === null || doc.original.readOnly) return false;
    if (!isFileDirty(doc)) return true;
    update({ saving: true, loadError: '' });
    const savingDoc = { ...doc, error: '' };
    replace(savingDoc);
    try {
      const result = await saveAction.current(doc.repository, doc.file, doc.original.revision, doc.draft);
      if (!result) return false;
      if (current.current.documents.includes(savingDoc)) replace({ ...savingDoc, original: result, external: false });
      return true;
    } catch (error) {
      if (current.current.documents.includes(savingDoc)) replace({ ...savingDoc, error: String(error) });
      return false;
    } finally { if (doc.repository === snapshotRef.current.path) update({ saving: false }); }
  }

  function confirmFile(file: string): Promise<boolean> {
    if (pending.current) return pending.current.promise;
    const doc = current.current.documents.find(item => item.file === file);
    if (!doc || !isFileDirty(doc)) return Promise.resolve(true);
    cancelLoad();
    let resolve!: (value: boolean) => void;
    const promise = new Promise<boolean>(done => { resolve = done; });
    pending.current = { promise, resolve };
    update({ activeFile: file, confirming: true, visible: true, loadError: '' });
    return promise;
  }

  function confirmLeave(): Promise<boolean> {
    if (leaving.current) return leaving.current;
    if (current.current.saving || pending.current) return Promise.resolve(false);
    if (!anyDirty()) return Promise.resolve(true);
    const repository = snapshotRef.current.path;
    const request = (async () => {
      for (const doc of current.current.documents.filter(isFileDirty)) {
        if (repository !== snapshotRef.current.path || !await confirmFile(doc.file)) return false;
      }
      return repository === snapshotRef.current.path;
    })();
    leaving.current = request;
    void request.then(() => { if (leaving.current === request) leaving.current = null; });
    return request;
  }

  async function decide(choice: 'save' | 'discard' | 'cancel') {
    if (current.current.saving || !pending.current) return;
    if (choice === 'save' && !await save()) return;
    const doc = activeDocument(current.current);
    if (choice === 'discard' && doc) replace({ ...doc, draft: doc.original.content ?? '', key: ++sequence.current });
    const request = pending.current;
    pending.current = null;
    update({ confirming: false });
    request?.resolve(choice !== 'cancel');
  }

  async function load(files: string[], { force = false, position, onConflict, dependency }: {
    force?: boolean; position?: FilePosition; onConflict?: (file: string) => void;
    dependency?: { source: string; reference: PackageImport };
  } = {}) {
    if (current.current.saving || pending.current || leaving.current || (!files.length && !dependency)) return;
    const repository = snapshotRef.current.path;
    if (!repository) return;
    if (force && !await confirmFile(files[0])) return;
    if (repository !== snapshotRef.current.path) return;
    const target = position ? { ...position, request: ++reveal.current } : undefined;
    const token = ++sequence.current;
    loadingFiles.current = { repository, files };
    update({ visible: true, loading: true, loadError: '' });
    const isCurrent = () => token === sequence.current && repository === snapshotRef.current.path;
    try {
      if (dependency) {
        files = await resolvePackageImport(repository, dependency.source, dependency.reference, isCurrent);
        if (!isCurrent()) return;
        loadingFiles.current = { repository, files };
      }
      let lastError: unknown;
      for (const file of files) {
        const existing = current.current.documents.find(doc => doc.repository === repository && doc.file === file);
        if (!force && existing) {
          if (target) replace({ ...existing, target });
          update({ activeFile: file });
          return;
        }
        let original: ProjectText;
        try { original = await project.readFile(repository, file); }
        catch (error) {
          if (!isCurrent()) return;
          if (!onConflict) throw error;
          lastError = error;
          continue;
        }
        if (!isCurrent()) return;
        if (onConflict && snapshotRef.current.files.some(entry => entry.path === file && entry.conflicted)) {
          onConflict(file);
          return;
        }
        const doc: EditorDocument = { repository, file, original, draft: original.content ?? '', key: token, target };
        const { documents } = current.current;
        update({ activeFile: file, documents: existing ? documents.map(item => item === existing ? doc : item) : [...documents, doc] });
        return;
      }
      const reference = dependency ? [dependency.reference.name, dependency.reference.subpath].filter(Boolean).join('/') : files[0];
      update({ loadError: `无法打开引用文件 ${reference}${lastError ? `：${String(lastError)}` : ''}` });
    } catch (error) { if (isCurrent()) update({ loadError: String(error) }); }
    finally { if (isCurrent()) { loadingFiles.current = null; update({ loading: false }); } }
  }

  const handlers = useRef({ confirmLeave });
  handlers.current = { confirmLeave };
  useEffect(() => registerPendingChangesGuard(() => handlers.current.confirmLeave(), anyDirty), []);
  useEffect(() => {
    sequence.current++;
    loadingFiles.current = null;
    pending.current?.resolve(false);
    pending.current = null;
    leaving.current = null;
    update(initial);
  }, [snapshot.path]);
  useEffect(() => () => { sequence.current++; pending.current?.resolve(false); }, []);

  useEffect(() => {
    let cancelled = false;
    const activeDocumentHost = editorDocument ?? document;
    const editorWindow = activeDocumentHost.defaultView ?? window;
    const check = () => {
      const doc = activeDocument(current.current);
      if (!doc || current.current.loading || current.current.saving || !activeDocumentHost.hasFocus() || activeDocumentHost.hidden) return;
      const token = sequence.current;
      void project.readFile(doc.repository, doc.file).then(original => {
        const active = activeDocument(current.current);
        if (cancelled || token !== sequence.current || active?.key !== doc.key || current.current.saving || active.original.revision !== doc.original.revision) return;
        if (original.revision === active.original.revision && original.reason === active.original.reason && Boolean(original.readOnly) === Boolean(active.original.readOnly)) return;
        if (isFileDirty(active)) replace({ ...active, external: true });
        else replace({ ...active, original, draft: original.content ?? '', key: ++sequence.current, external: false, error: '' });
      }).catch(error => {
        const active = activeDocument(current.current);
        if (!cancelled && token === sequence.current && active?.key === doc.key && !current.current.saving && active.original.revision === doc.original.revision) {
          replace({ ...active, external: true, error: String(error) });
        }
      });
    };
    check();
    editorWindow.addEventListener('focus', check);
    const interval = window.setInterval(check, 8000);
    return () => { cancelled = true; editorWindow.removeEventListener('focus', check); window.clearInterval(interval); };
  }, [snapshot, editorDocument]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (anyDirty()) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  function removeFiles(matches: (file: string) => boolean, preferred?: string | null) {
    const { documents, activeFile } = current.current;
    const remaining = documents.filter(doc => !matches(doc.file));
    if (remaining.length === documents.length) return;
    const activeIndex = documents.findIndex(doc => doc.file === activeFile);
    const next = documents.slice(activeIndex + 1).find(doc => !matches(doc.file));
    const previous = documents.slice(0, Math.max(activeIndex, 0)).reverse().find(doc => !matches(doc.file));
    update({ documents: remaining, activeFile: remaining.find(doc => doc.file === preferred)?.file ?? next?.file ?? previous?.file ?? null, loadError: '' });
  }

  const doc = activeDocument(state);
  return {
    ...state, document: doc, dirty: Boolean(doc && isFileDirty(doc)), error: state.loadError || doc?.error || '',
    external: Boolean(doc?.external), save, decide,
    open: (file: string, position?: FilePosition) => load([file], { position }),
    openRelated: (reference: FileReference, sourceKey: number, onConflict: (file: string) => void) => {
      const source = activeDocument(current.current);
      if (!current.current.visible || source?.key !== sourceKey) return;
      return Array.isArray(reference) ? load(reference, { onConflict }) : load([], { onConflict, dependency: { source: source.file, reference } });
    },
    reload: () => { const active = activeDocument(current.current); if (active) void load([active.file], { force: true }); },
    close: async () => { if (await confirmLeave()) { cancelLoad(); update({ visible: false }); } },
    closeFile: async (file: string) => {
      if (current.current.saving || pending.current || leaving.current) return;
      const { activeFile } = current.current;
      const repository = snapshotRef.current.path;
      const confirmed = await confirmFile(file);
      if (repository !== snapshotRef.current.path) return;
      if (!confirmed) {
        update({ activeFile });
        return;
      }
      if (loadingFiles.current?.files.includes(file)) cancelLoad();
      removeFiles(path => path === file, activeFile);
    },
    deleted: (repository: string, file: string, directory: boolean) => {
      if (repository !== snapshotRef.current.path) return;
      const matches = (path: string) => path === file || directory && path.startsWith(`${file}/`);
      const loading = loadingFiles.current;
      if (loading?.repository === repository && loading.files.some(matches)) cancelLoad();
      removeFiles(matches, current.current.activeFile);
    },
    change: (draft: string, key?: number) => {
      const doc = key === undefined ? activeDocument(current.current) : current.current.documents.find(item => item.key === key);
      if (doc && draft !== doc.draft && !doc.original.readOnly && !current.current.saving && !pending.current && !leaving.current) replace({ ...doc, draft });
    },
  };
}

export type FileEditor = ReturnType<typeof useFileEditor>;
