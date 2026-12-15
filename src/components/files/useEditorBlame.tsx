import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import type { ChangeDesc, Line, Text } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { git, isDesktop } from '../../services/git';
import type { ProjectText } from '../../services/project';
import { BlameTooltip, createBlameLookup, type BlameAnchor, type BlameLookup } from '../diff/LineBlame';

type Target = BlameAnchor & { line: Line };
type Edits = { base: Text; changes: ChangeDesc };

// Map both boundaries back to the saved document. An inserted duplicate must
// never inherit the author of a different line with the same text.
function savedLine(line: Line, edits: Edits) {
  const reverse = edits.changes.invertedDesc;
  const from = reverse.mapPos(line.from, 1);
  const to = reverse.mapPos(line.to, -1);
  const original = edits.base.lineAt(from);
  return original.from === from && original.to === to && original.text === line.text ? original : null;
}

export function useEditorBlame(view: RefObject<EditorView | null>, repository: string, file: string,
  original?: ProjectText, head?: string | null, external?: boolean) {
  const edits = useRef<Edits | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [target, setTarget] = useState<Target | null>(null);
  const scope = useMemo(() => ({ repository, file, head, original, external }), [repository, file, head, original, external]);
  const [requested, setRequested] = useState<typeof scope>();
  const [result, setResult] = useState<{ scope: typeof scope; lookup?: BlameLookup; message?: string }>();
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setTarget(null);
  }, []);

  useEffect(() => { edits.current = null; }, [original]);
  useEffect(() => {
    hide();
    return () => window.clearTimeout(timer.current);
  }, [scope, hide]);
  useEffect(() => {
    if (!target) return;
    const doc = target.row.ownerDocument;
    const win = doc.defaultView;
    doc.addEventListener('pointerdown', hide, true);
    doc.addEventListener('scroll', hide, true);
    win?.addEventListener('resize', hide);
    win?.addEventListener('blur', hide);
    return () => {
      doc.removeEventListener('pointerdown', hide, true);
      doc.removeEventListener('scroll', hide, true);
      win?.removeEventListener('resize', hide);
      win?.removeEventListener('blur', hide);
    };
  }, [target, hide]);

  useEffect(() => {
    if (requested !== scope || !original?.content || external) return;
    // Switching SVG preview modes can remount CodeMirror with an existing draft
    // but no edit history. Do not guess attribution from coincidentally equal rows.
    const base = edits.current?.base ?? view.current?.state.doc;
    if (base?.toString() !== original.content) {
      setResult({ scope, message: '草稿与磁盘内容不同，保存后可查看作者' });
      return;
    }
    let cancelled = false;
    let settled = false;
    void git.blame(repository, file, false, 'editor').then(({ modified }) => {
      if (cancelled) return;
      if (!modified) { setResult({ scope, message: '此文件暂无逐行作者信息' }); return; }
      const source = original.bom ? modified.source.replace(/^\uFEFF/, '') : modified.source;
      if (source.includes('\r')) { setResult({ scope, message: 'Git 无法按旧式 CR 换行识别逐行作者' }); return; }
      if (source !== original.content) { setResult({ scope, message: '文件内容不一致，请重新读取后查看作者' }); return; }
      setResult({ scope, lookup: createBlameLookup({ ...modified, source }) });
    }).catch(() => {
      if (!cancelled) setResult({ scope, message: '无法读取逐行作者，请重新读取文件后重试' });
    }).finally(() => { settled = true; });
    return () => {
      cancelled = true;
      if (!settled && isDesktop()) void git.cancelBlame(repository, 'editor').catch(() => {});
    };
  }, [requested, scope, original, external, repository, file, view]);

  function inspect(event: MouseEvent, click: boolean) {
    const editor = view.current;
    if (!editor || !original || head === undefined) return;
    const row = (event.target as HTMLElement).closest?.<HTMLElement>('.cm-line, .cm-lineNumbers .cm-gutterElement');
    const gutter = row?.classList.contains('cm-gutterElement');
    if (!row || event.buttons || event.ctrlKey || event.metaKey || (click && !gutter)) { hide(); return; }
    if (row === target?.row && !click) return;
    hide();
    const x = event.clientX;
    const show = () => {
      if (!row.isConnected || !editor.dom.contains(row)) return;
      if (!gutter && (!editor.state.selection.main.empty || editor.dom.querySelector('.editor-image-preview'))) return;
      const doc = editor.state.doc;
      const number = gutter ? Number(row.textContent) : doc.lineAt(editor.posAtDOM(row)).number;
      if (!Number.isInteger(number) || number < 1 || number > doc.lines) return;
      const line = doc.line(number);
      if (!line.text && number === doc.lines) return;
      setTarget({ row, line, x });
      setRequested(scope);
    };
    if (click) show();
    else timer.current = window.setTimeout(show, gutter ? 180 : 550);
  }

  function details(line: Line) {
    if (external) return { message: '磁盘文件已变化，请重新读取后查看作者' };
    const saved = edits.current ? savedLine(line, edits.current) : line;
    if (!saved || !original?.content) return { commit: { author: '你', summary: '未保存的更改', time: null } };
    if (result?.scope !== scope) return { message: '正在读取逐行作者…' };
    return { commit: result.lookup?.(saved.number, saved.text), message: result.message ?? '此行暂无作者信息' };
  }
  return {
    recordChange(update: ViewUpdate) {
      hide();
      const previous = edits.current;
      edits.current = previous
        ? { base: previous.base, changes: previous.changes.composeDesc(update.changes.desc) }
        : { base: update.startState.doc, changes: update.changes.desc };
    },
    events: {
      onMouseOver: (event: MouseEvent) => inspect(event, false),
      onClick: (event: MouseEvent) => inspect(event, true),
      onMouseLeave: hide, onKeyDown: hide, onMouseDown: hide, onScrollCapture: hide,
    },
    tooltip: target && requested === scope && <BlameTooltip anchor={target} {...details(target.line)} />,
  };
}
