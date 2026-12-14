import { Fragment, useLayoutEffect, useRef } from 'react';
import type { ConflictBlock } from './conflicts';

const lineHeight = 24;
const chosenLabels = { ours: '已选当前', theirs: '已选传入', both: '保留双方' };

export interface AppliedBlock {
  number: number;
  side: keyof typeof chosenLabels;
  originalLine: number;
  count: number;
  removedLines: number;
}

export function ConflictResultEditor({ content, blocks, unmatched, pending, selectedNumber, history, locked, onChange }: {
  content: string; blocks: ConflictBlock[]; unmatched: number[]; pending: number[];
  selectedNumber: number; history: AppliedBlock[]; locked: boolean; onChange: (value: string) => void;
}) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const bandsRef = useRef<HTMLDivElement>(null);
  const current = blocks[pending.indexOf(selectedNumber)];
  // Choices may be made out of order. Project original line numbers onto the current draft.
  let removed = 0;
  const applied = [...history].sort((a, b) => a.number - b.number).map(edit => {
    const line = edit.originalLine - removed;
    removed += edit.removedLines;
    return { ...edit, line };
  });
  const focusLine = current?.lines.start ?? unmatched[0] ?? applied.find(edit => edit.number === history.at(-1)?.number)?.line;
  function syncScroll() {
    if (bandsRef.current && editorRef.current) bandsRef.current.style.transform = `translateY(-${editorRef.current.scrollTop}px)`;
  }
  useLayoutEffect(() => {
    const editor = editorRef.current!;
    if (focusLine !== undefined && editor !== editor.ownerDocument.activeElement) {
      const padding = parseFloat(getComputedStyle(editor).paddingTop) || 0;
      editor.scrollTop = Math.max(0, (focusLine - 1) * lineHeight + padding);
      editor.scrollLeft = 0;
    }
    syncScroll();
  }, [content, focusLine]);

  function band(kind: string, line: number, count: number, label: string, active = false) {
    if (!count) return null;
    return <div key={line} className={`result-band result-${kind}${active ? ' is-active' : ''}`} data-line={line}
      style={{ top: line * lineHeight, height: count * lineHeight }}><span>{label}</span></div>;
  }

  return <div className="conflict-result" style={{ lineHeight: `${lineHeight}px` }}>
    <div className="result-bands" aria-hidden="true" ref={bandsRef}>
      {blocks.map((block, index) => {
        const { start, base, divider, end } = block.lines;
        return <Fragment key={start}>
          {band('ours', start, (base < 0 ? divider : base) - start, `${pending[index]} · 当前版本`, block === current)}
          {base >= 0 && band('base', base, divider - base, '共同祖先')}
          {band('theirs', divider, end - divider, '传入版本')}
          {band('end', end, 1, '冲突结束')}
        </Fragment>;
      })}
      {unmatched.map(line => band('unmatched', line, 1, '残留标记'))}
      {applied.map(edit => band('accepted', edit.line, edit.count, `${edit.number} · ${chosenLabels[edit.side]}`))}
    </div>
    <textarea ref={editorRef} className="conflict-result-editor" aria-label="编辑合并结果" spellCheck={false}
      value={content} disabled={locked} onScroll={syncScroll} onChange={event => onChange(event.target.value)} />
  </div>;
}
