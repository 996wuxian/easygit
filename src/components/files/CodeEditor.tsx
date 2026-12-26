import { useEffect, useRef, useState } from 'react';
import { IconFolderOpen } from '@tabler/icons-react';
import { Compartment, EditorState, Transaction, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { createEditorSearchPanel } from './editorSearchPanel';
import { ContextMenu } from '../ContextMenu';
import { editorReferences, referenceAtMouse, revealImageReference, type ImageReferenceMenu } from './editorReferences';
import type { FileReference } from './referencePaths';
import type { EditorDocument } from './useFileEditor';
import { useEditorBlame } from './useEditorBlame';

const highlighting = HighlightStyle.define([
  { tag: tags.keyword, class: 'editor-token-keyword' },
  { tag: [tags.string, tags.regexp], class: 'editor-token-string' },
  { tag: [tags.number, tags.bool, tags.null], class: 'editor-token-number' },
  { tag: [tags.variableName, tags.propertyName], class: 'editor-token-variable' },
  { tag: [tags.typeName, tags.className], class: 'editor-token-type' },
  { tag: tags.comment, class: 'editor-token-comment' },
  { tag: tags.tagName, class: 'editor-token-tag' },
  { tag: tags.attributeName, class: 'editor-token-type' },
  { tag: [tags.heading1, tags.heading2], class: 'editor-token-heading-major' },
  { tag: tags.heading, class: 'editor-token-heading' },
  { tag: tags.strong, class: 'editor-token-strong' },
  { tag: tags.emphasis, class: 'editor-token-emphasis' },
  { tag: tags.strikethrough, class: 'editor-token-strike' },
  { tag: tags.quote, class: 'editor-token-quote' },
  { tag: [tags.link, tags.url], class: 'editor-token-link' },
  { tag: tags.monospace, class: 'editor-token-code' },
  { tag: [tags.list, tags.processingInstruction, tags.meta, tags.contentSeparator], class: 'editor-token-meta' },
]);

async function language(file: string, references: Extension, follow: (files: string[]) => void): Promise<Extension> {
  const extension = file.split('.').pop()?.toLowerCase();
  switch (extension) {
    case 'js': case 'jsx': case 'ts': case 'tsx': case 'mjs': case 'cjs': case 'mts': case 'cts':
      return [(await import('@codemirror/lang-javascript')).javascript({ typescript: ['ts', 'tsx', 'mts', 'cts'].includes(extension), jsx: extension === 'jsx' || extension === 'tsx' }), references];
    case 'json': return (await import('@codemirror/lang-json')).json();
    case 'html': case 'htm': return [(await import('@codemirror/lang-html')).html(), references];
    case 'vue': return [references, (await import('./vueNavigation')).vueNavigation(file, follow)];
    case 'css': case 'scss': return (await import('@codemirror/lang-css')).css();
    case 'md': case 'mdx': return (await import('@codemirror/lang-markdown')).markdown();
    case 'rs': return (await import('@codemirror/lang-rust')).rust();
    case 'py': return (await import('@codemirror/lang-python')).python();
    default: return [];
  }
}

export default function CodeEditor({ repository, file, content, readOnly, target, onChange, onSave, onFollow, notify, original, blameHead, external }: {
  original?: EditorDocument['original']; blameHead?: string | null; external?: boolean;
  repository: string; file: string; content: string; readOnly: boolean; onChange: (value: string) => void; onSave: () => void;
  target?: EditorDocument['target']; onFollow: (reference: FileReference) => void; notify?: (message: string, error?: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const blame = useEditorBlame(view, repository, file, original, blameHead, external);
  const [imageMenu, setImageMenu] = useState<ImageReferenceMenu | null>(null);
  const callbacks = useRef({ onChange, onSave, onFollow });
  callbacks.current = { onChange, onSave, onFollow };
  const editable = useRef(new Compartment());
  useEffect(() => {
    const mode = new Compartment();
    const parent = host.current!;
    const root = parent.ownerDocument;
    const styleNonce = root.querySelector<HTMLStyleElement>('style[nonce]')?.nonce;
    const editor = new EditorView({ parent, root, state: EditorState.create({ doc: content, extensions: [
      ...(styleNonce ? [EditorView.cspNonce.of(styleNonce)] : []),
      lineNumbers(), drawSelection(), highlightActiveLine(), history(), indentOnInput(), bracketMatching(),
      syntaxHighlighting(highlighting), search({ top: true, createPanel: createEditorSearchPanel }), highlightSelectionMatches(),
      EditorState.phrases.of({ 'current match': '当前匹配', 'on line': '位于行', 'replaced match on line $': '已替换第 $ 行的匹配', 'replaced $ matches': '已替换 $ 处匹配' }),
      EditorView.contentAttributes.of({ 'aria-label': `编辑文件 ${file}`, spellcheck: 'false' }),
      keymap.of([{ key: 'Mod-s', run: () => { callbacks.current.onSave(); return true; } }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      editable.current.of(EditorState.readOnly.of(readOnly)), mode.of([]),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        blame.recordChange(update);
        callbacks.current.onChange(update.state.doc.toString());
      }),
    ] }) });
    view.current = editor;
    let disposed = false;
    const follow = (reference: FileReference) => callbacks.current.onFollow(reference);
    void language(file, editorReferences(file, repository, follow, setImageMenu), follow).then(extension => { if (!disposed) editor.dispatch({ effects: mode.reconfigure(extension) }); }).catch(() => { /* Plain text remains editable if a language chunk fails. */ });
    return () => { disposed = true; view.current = null; editor.destroy(); };
    // The parent gives each loaded document a stable key. React updates must not reset undo history.
  }, []);
  useEffect(() => { view.current?.dispatch({ effects: editable.current.reconfigure(EditorState.readOnly.of(readOnly)) }); }, [readOnly]);
  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== content) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: content }, annotations: Transaction.addToHistory.of(false) });
  }, [content]);
  useEffect(() => {
    const editor = view.current;
    if (!editor || !target) return;
    const line = editor.state.doc.line(Math.max(1, Math.min(editor.state.doc.lines, target.line)));
    const from = Math.min(line.to, line.from + Math.max(0, target.column - 1));
    const to = Math.min(line.to, from + Math.max(0, target.length));
    editor.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    editor.focus();
  }, [target]);
  return <>
    <div ref={host} className="project-code-editor" {...blame.events} onContextMenu={event => {
      if (!view.current) return;
      const files = referenceAtMouse(view.current, file, event)?.imageFiles;
      if (!files) return;
      event.preventDefault();
      setImageMenu({ files, x: event.clientX, y: event.clientY });
    }} />
    {blame.tooltip}
    {imageMenu && <ContextMenu compact x={imageMenu.x} y={imageMenu.y} label="图片引用操作" onClose={() => setImageMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        setImageMenu(null);
        void revealImageReference(repository, imageMenu.files).catch(error => notify?.(`无法打开图片所在位置：${String(error)}`, true));
      }}><IconFolderOpen size={16} />打开文件所在位置</button>
    </ContextMenu>}
  </>;
}
