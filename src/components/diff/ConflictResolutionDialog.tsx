import { useEffect, useMemo, useRef, useState } from 'react';
import { IconAlertTriangle, IconArrowBackUp, IconCheck, IconChevronLeft, IconChevronRight, IconLoader2, IconRefresh } from '@tabler/icons-react';
import { git, type ConflictFile, type ConflictResolution } from '../../services/git';
import { Dialog } from '../Dialog';
import { ConflictVersions } from './ConflictVersions';
import { ConflictBlockDiff } from './ConflictBlockDiff';
import { ConflictResultEditor, type AppliedBlock } from './ConflictResultEditor';
import { acceptConflictBlock, hasConflictMarkers, parseConflictDocument } from './conflicts';
import './diff.css';

interface BlockEdit extends AppliedBlock { start: number; end: number; original: string }

export function ConflictResolutionDialog({ path, file, operation, busy, onResolve, onClose }: {
  path: string; file: string; operation: string | null; busy: boolean;
  onResolve: (file: string, revision: string, resolution: ConflictResolution, content?: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [data, setData] = useState<ConflictFile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [content, setContent] = useState('');
  const [history, setHistory] = useState<BlockEdit[]>([]);
  const [selectedNumber, setSelectedNumber] = useState(1);
  const comparisonRef = useRef<HTMLHeadingElement>(null);
  const [resolution, setResolution] = useState<ConflictResolution | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [saving, setSaving] = useState(false);
  const locked = busy || saving;
  const dirty = data && (content !== (data.working ?? '') || resolution !== (data.binary || !data.workingExists ? null : 'content'));
  const close = () => { if (!locked) { if (dirty) setConfirmClose(true); else onClose(); } };

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    void git.conflict(path, file).then(result => {
      if (cancelled) return;
      setData(result);
      setContent(result.working ?? '');
      setHistory([]);
      setSelectedNumber(1);
      setResolution(result.binary || !result.workingExists ? null : 'content');
    }).catch(error => { if (!cancelled) setError(String(error)); });
    return () => { cancelled = true; };
  }, [path, file, attempt]);

  const { blocks, unmatched } = useMemo(() => parseConflictDocument(content, data?.markerSize), [content, data]);
  const unresolved = blocks.length > 0 || unmatched.length > 0;
  const workingUnresolved = useMemo(() => hasConflictMarkers(data?.working ?? '', data?.markerSize), [data]);
  const completed = new Set(history.map(edit => edit.number));
  const pending = Array.from({ length: blocks.length + history.length }, (_, index) => index + 1).filter(number => !completed.has(number));
  const index = pending.indexOf(selectedNumber);
  const block = blocks[index];

  function choose(side: 'ours' | 'theirs' | 'both') {
    if (locked || !block) return;
    const next = acceptConflictBlock(content, block, side);
    const { start, base, divider, end } = block.lines;
    const ours = (base < 0 ? divider : base) - start - 1;
    const theirs = end - divider - 1;
    const count = side === 'ours' ? ours : side === 'theirs' ? theirs : ours + theirs;
    const originalLine = history.reduce((line, edit) => edit.number < selectedNumber ? line + edit.removedLines : line, start);
    // Store only the replaced slice. Undo in reverse order restores its exact offsets and line endings.
    setHistory([...history, {
      number: selectedNumber, side, originalLine, count, removedLines: end - start + 1 - count,
      start: block.start, end: block.end + next.length - content.length, original: content.slice(block.start, block.end),
    }]);
    setSelectedNumber(pending[index + 1] ?? pending[index - 1] ?? 1);
    setContent(next);
  }
  function undo() {
    const edit = history.at(-1);
    if (locked || !edit) return;
    setContent(content.slice(0, edit.start) + edit.original + content.slice(edit.end));
    setSelectedNumber(edit.number);
    setHistory(history.slice(0, -1));
  }
  const canSave = data && resolution && !locked
    && !(resolution === 'content' && unresolved)
    && !(resolution === 'working' && workingUnresolved);
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      if (await onResolve(file, data.revision, resolution, resolution === 'content' ? content : undefined)) onClose();
      else setError('未能保存解决结果，请查看错误提示。若文件已变化，可重新打开以读取最新内容。');
    } catch (error) { setError(String(error)); }
    finally { setSaving(false); }
  };

  return <Dialog title="解决文件冲突" className="conflict-resolution-dialog" onClose={close}>
    <div className="conflict-dialog-body">
    <div className="conflict-file-heading"><IconAlertTriangle size={17} /><code title={file}>{file}</code><span>{operation ?? '冲突'}</span>
      {resolution === 'content' && <button className="text-button" onClick={() => {
        comparisonRef.current?.focus({ preventScroll: true });
        comparisonRef.current?.scrollIntoView({ block: 'start' });
      }}>查看整文件对比</button>}
    </div>
    {operation === 'rebase' && <p className="conflict-help">Rebase 期间，当前版本（ours）是变基目标，传入版本（theirs）是正在重放的提交。</p>}
    {error && <div className="conflict-error" role="alert">{error}{!data && <button className="text-button" onClick={() => setAttempt(value => value + 1)}><IconRefresh size={14} />重试读取</button>}</div>}
    {!data ? !error && <div className="diff-empty"><IconLoader2 size={24} className="spin" /><span>正在读取冲突版本…</span></div> : <>
      {resolution === 'content' && block && <div className="conflict-blocks" aria-label="待处理冲突块">
        <section className="conflict-block">
          <div>
            <div className="conflict-block-nav">
              <button className="icon-button" aria-label="上一个待处理冲突" disabled={locked || index <= 0} onClick={() => setSelectedNumber(pending[index - 1])}><IconChevronLeft size={15} /></button>
              <strong>冲突块 {selectedNumber}</strong>
              <button className="icon-button" aria-label="下一个待处理冲突" disabled={locked || index >= pending.length - 1} onClick={() => setSelectedNumber(pending[index + 1])}><IconChevronRight size={15} /></button>
              <span role="status">剩余 {blocks.length} 处</span>
            </div>
            <div className="conflict-block-choices">{(['ours', 'theirs', 'both'] as const).map(side => {
              const label = { ours: '使用当前', theirs: '使用传入', both: '保留双方' }[side];
              return <button className="secondary-button" key={side} disabled={locked} aria-label={`冲突块 ${selectedNumber} ${label}`} onClick={() => choose(side)}>{label}</button>;
            })}</div>
          </div>
          <ConflictBlockDiff key={selectedNumber} block={block} number={selectedNumber} />
        </section>
      </div>}
      <div className="conflict-result-heading"><h3>合并结果</h3><div>
        {!data.binary && <button className="text-button" aria-pressed={resolution === 'content'} disabled={locked} onClick={() => setResolution('content')}>编辑合并结果</button>}
        {!data.binary && data.workingExists && <button className="text-button" aria-pressed={resolution === 'working'} disabled={locked || workingUnresolved} title={workingUnresolved ? '工作区仍包含冲突标记' : '使用已在外部编辑器解决的工作区文件'} onClick={() => setResolution('working')}>保留工作区文件</button>}
        <button className="text-button" aria-pressed={resolution === 'delete'} disabled={locked} onClick={() => setResolution('delete')}>删除文件</button>
      </div></div>
      {resolution === 'content' && <>
        <ConflictResultEditor content={content} blocks={blocks} unmatched={unmatched} pending={pending}
          selectedNumber={selectedNumber} history={history} locked={locked} onChange={value => {
          setContent(value);
          setHistory([]);
          setSelectedNumber(1);
        }} />
        <p className="conflict-help" role="status">{unresolved ? blocks.length ? '逐块选择或直接编辑。保留双方会先放当前版本，再放传入版本。' : '冲突标记不完整，请在合并结果中手动处理。' : '冲突标记已清除，请检查合并结果后保存。'}</p>
      </>}
      {resolution !== 'content' && <p className="conflict-help" role="status">{resolution === 'ours' ? data.oursExists ? '将用当前版本替换整个文件，包括冲突块以外的内容。' : '当前版本中此文件已被删除，保存后会删除工作区文件。' : resolution === 'theirs' ? data.theirsExists ? '将用传入版本替换整个文件，包括冲突块以外的内容。' : '传入版本中此文件已被删除，保存后会删除工作区文件。' : resolution === 'delete' ? '保存后会删除此文件，并将删除作为解决结果暂存。' : resolution === 'working' ? '将保留当前工作区文件，并标记已解决。' : '请选择要保留的版本或删除文件。'}</p>}
      <div className="conflict-result-heading"><h3 ref={comparisonRef} tabIndex={-1}>整文件对比</h3><span>下方选择会替换整个文件，包括冲突以外的修改</span></div>
      <ConflictVersions data={data} resolution={resolution} locked={locked} onChoose={setResolution} />
    </>}
    </div>
    <div className="conflict-dialog-actions">
      {resolution === 'content' && <button className="text-button" disabled={locked || !history.length} onClick={undo}><IconArrowBackUp size={15} />撤销上一步</button>}
      <span>保存后自动暂存</span>
      <button className="secondary-button" disabled={locked} onClick={close}>取消</button>
      <button className="primary-button" disabled={!canSave} onClick={() => { void save(); }}>{locked ? <IconLoader2 className="spin" size={15} /> : <IconCheck size={15} />}保存并标记已解决</button>
    </div>
    {confirmClose && <div className="conflict-close-confirmation" role="alert"><span>放弃尚未保存的解决结果？</span><button className="secondary-button" onClick={() => setConfirmClose(false)}>继续编辑</button><button className="secondary-button" onClick={onClose}>放弃编辑</button></div>}
  </Dialog>;
}
