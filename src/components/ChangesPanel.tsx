import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { IconArrowUp, IconCheck, IconChevronRight, IconCircleCheck, IconFileCode, IconFolderOpen, IconGitMerge, IconHistory, IconLink, IconLoader2, IconMinus, IconPlus, IconSparkles, IconTrash, IconX } from '@tabler/icons-react';
import type { GitFile, RepositorySnapshot } from '../services/git';
import { project } from '../services/project';
import type { RepositoryTask } from '../services/useRepository';
import { ContextMenu } from './ContextMenu';
import './panels.css';

interface ChangesProps {
  onHistory?: (file: string) => void;
  message: string; onMessageChange: (message: string) => void;
  snapshot: RepositorySnapshot; selected: string | null; selectedStaged?: boolean;
  filter?: string;
  onSelect: (path: string, staged: boolean) => void;
  onStage: (paths: string[]) => void; onUnstage: (paths: string[]) => void;
  onDiscard: (paths: string[], scope: 'file' | 'all' | 'selection') => void;
  onResolveConflict: (file: string) => void; onCommit: (message: string) => Promise<boolean>;
  canPush: boolean; pushTitle: string; onPush: () => void; onCancelPush?: () => void;
  onGenerateCommitMessage: () => void; generatingCommitMessage: boolean; busy: boolean;
  activeOperation?: RepositoryTask | null;
  notify?: (message: string, error?: boolean) => void;
}

const COMPACT_TEXTAREA_HEIGHT = 36;
const EXPANDED_TEXTAREA_HEIGHT = 78;
const MAX_TEXTAREA_HEIGHT = 148;

export function ChangesPanel({ snapshot, message, onMessageChange, selected, selectedStaged, filter = '', onSelect, onStage, onUnstage, onDiscard, onHistory, onResolveConflict, onCommit, canPush, pushTitle, onPush, onCancelPush, onGenerateCommitMessage, generatingCommitMessage, busy, activeOperation, notify }: ChangesProps) {
  const [collapsedGroups, setCollapsedGroups] = useState({ pending: false, staged: false });
  const [selection, setSelection] = useState<{ staged: boolean; paths: string[] }>({ staged: false, paths: [] });
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const [menuWorking, setMenuWorking] = useState(false);
  const [justCommitted, setJustCommitted] = useState(false);
  const anchor = useRef<{ staged: boolean; path: string } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const pending = snapshot.files.filter(f => f.unstaged || f.untracked && !f.staged);
  const staged = snapshot.files.filter(f => f.staged);
  const matches = (f: GitFile) => f.path.toLowerCase().includes(filter.toLowerCase());
  const selectionPaths = new Set(selection.paths);
  const chosen = (selection.staged ? staged : pending).filter(file => selectionPaths.has(file.path) && matches(file));
  const chosenPaths = new Set(chosen.map(file => file.path));
  const selectionConflict = chosen.some(file => file.conflicted);
  const committing = activeOperation?.kind === 'commit';
  const pushing = activeOperation?.kind === 'push';
  const hasMessage = Boolean(message.trim());
  const hasCommitInput = Boolean(hasMessage && staged.length > 0);
  const showPush = !committing && !hasCommitInput && (pushing || canPush || justCommitted);
  const showCommit = !showPush && (committing || hasMessage);
  const expandedComposer = showPush || showCommit;
  const commitReason = busy ? activeOperation?.label ?? '请等待当前操作完成' : generatingCommitMessage ? '正在生成提交信息…' : snapshot.files.some(file => file.conflicted) ? '请先解决冲突文件' : snapshot.operation && snapshot.operation !== 'merge' ? '请通过操作提示条继续当前 Git 操作' : !staged.length ? '请先暂存要提交的文件' : !hasMessage ? '请填写提交信息' : '';
  const submit = async () => {
    if (commitReason) return;
    if (await onCommit(message)) {
      onMessageChange('');
      setJustCommitted(true);
    }
  };
  useEffect(() => {
    if (hasCommitInput) setJustCommitted(false);
  }, [hasCommitInput]);
  useEffect(() => {
    setSelection({ staged: false, paths: [] });
    anchor.current = null;
    setMenu(null);
  }, [filter]);
  useEffect(() => {
    const available = new Set((selection.staged ? staged : pending).map(file => file.path));
    if (selection.paths.some(path => !available.has(path))) setSelection(current => ({ ...current, paths: current.paths.filter(path => available.has(path)) }));
  }, [snapshot.files, selection]);
  useEffect(() => {
    if (menu && !snapshot.files.some(file => file.path === menu.path)) setMenu(null);
  }, [snapshot.files, menu]);
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    const resize = () => {
      const minimum = expandedComposer ? EXPANDED_TEXTAREA_HEIGHT : COMPACT_TEXTAREA_HEIGHT;
      element.style.height = '0px';
      element.style.height = `${Math.min(MAX_TEXTAREA_HEIGHT, Math.max(minimum, element.scrollHeight + 2))}px`;
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => { if (element.clientWidth !== width) { width = element.clientWidth; resize(); } });
    observer.observe(element);
    return () => observer.disconnect();
  }, [message, expandedComposer]);

  function selectFile(file: GitFile, isStaged: boolean, event: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>) {
    const visible = (isStaged ? staged : pending).filter(matches).map(entry => entry.path);
    const previous = selection.staged === isStaged ? selection.paths : [];
    let paths: string[];
    if (event.shiftKey && anchor.current?.staged === isStaged && visible.includes(anchor.current.path)) {
      const from = visible.indexOf(anchor.current.path); const to = visible.indexOf(file.path);
      const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1);
      paths = event.ctrlKey || event.metaKey ? [...new Set([...previous, ...range])] : range;
    } else {
      paths = event.ctrlKey || event.metaKey ? previous.includes(file.path) ? previous.filter(path => path !== file.path) : [...previous, file.path] : [file.path];
      anchor.current = { staged: isStaged, path: file.path };
    }
    setSelection({ staged: isStaged, paths });
    onSelect(file.path, isStaged);
  }
  function openMenu(filePath: string, x: number, y: number) {
    if (!menuWorking) setMenu({ path: filePath, x, y });
  }
  async function executeMenuAction(filePath: string, action: 'reveal' | 'absolute' | 'relative') {
    if (menuWorking) return;
    setMenu(null);
    setMenuWorking(true);
    try {
      if (action === 'reveal') {
        if (!snapshot.path) throw new Error('尚未打开有效仓库');
        await project.revealEntry(snapshot.path, filePath);
      } else {
        if (!navigator.clipboard?.writeText) throw new Error('无法访问剪贴板');
        const text = action === 'relative'
          ? filePath
          : await (async () => {
            if (!snapshot.path) throw new Error('尚未打开有效仓库');
            return project.entryPath(snapshot.path, filePath);
          })();
        await navigator.clipboard.writeText(text);
        notify?.(action === 'relative' ? '已复制文件路径' : '已复制文件绝对路径');
      }
    } catch (error) {
      notify?.(`操作失败：${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      setMenuWorking(false);
    }
  }
  function row(file: GitFile, isStaged: boolean) {
    const name = file.path.split('/').pop();
    const directory = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    const change = isStaged ? file.indexStatus : file.worktreeStatus;
    const status = file.conflicted ? '冲突' : file.untracked ? 'U' : change === 'A' || change === 'D' ? change : 'M';
    const isSelected = selection.staged === isStaged && chosenPaths.has(file.path);
    const isPreview = !anchor.current && selected === file.path && (selectedStaged === undefined || selectedStaged === isStaged);
    return <div className={`file-row${isSelected || isPreview ? ' selected' : ''}`} key={`${file.path}-${isStaged}`}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openMenu(file.path, event.clientX, event.clientY); }}>
      <button className="file-select" aria-label={`选择${isStaged ? '已暂存' : '未暂存'}文件 ${file.path}`} aria-pressed={isSelected} onClick={event => selectFile(file, isStaged, event)}
        onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault(); event.stopPropagation();
            const bounds = event.currentTarget.getBoundingClientRect();
            openMenu(file.path, bounds.left, bounds.bottom);
          }
        }}
        title={`${file.path}\nCtrl 多选 · Shift 连选 · 右键更多操作`}>
        <IconFileCode size={17} className="file-icon" />
        <span className="file-label"><strong>{status === 'D' ? <del>{name}</del> : name}</strong><small>{directory || '仓库根目录'}</small></span>
        <span className={`file-status ${status === 'U' ? 'new' : file.conflicted ? 'conflict' : ''}`}>{status}</span>
      </button>
      {!isStaged && <button className="file-action icon-button discard-file-action" title={file.conflicted ? '冲突文件暂时无法撤回' : '撤回更改'} aria-label={`撤回更改 ${file.path}`} disabled={busy || file.conflicted} onClick={() => onDiscard([file.path], 'file')}><IconTrash size={15} /></button>}
      {file.conflicted
        ? <button className="text-button resolve-file-action" title="打开冲突解决工具" aria-label={`解决冲突 ${file.path}`} disabled={busy} onClick={() => onResolveConflict(file.path)}><IconGitMerge size={15} />解决</button>
        : <button className="file-action icon-button" title={isStaged ? '取消暂存' : '暂存文件'} aria-label={`${isStaged ? '取消暂存' : '暂存'} ${file.path}`} disabled={busy} onClick={() => isStaged ? onUnstage([file.path]) : onStage([file.path])}>{isStaged ? <IconMinus size={16} /> : <IconPlus size={16} />}</button>}
    </div>;
  }
  return <div className="changes-content">
    {chosen.length > 0 && <div className="file-selection-toolbar" role="group" aria-label="批量文件操作">
      <span>已选 {chosen.length} 项</span>
      {selection.staged ? <button className="text-button" disabled={busy} onClick={() => onUnstage(chosen.map(file => file.path))}><IconMinus size={14} />取消暂存所选</button> : <>
        <button className="text-button" disabled={busy || selectionConflict} title={selectionConflict ? '请先解决所选文件的冲突' : '暂存所选文件'} onClick={() => onStage(chosen.map(file => file.path))}><IconPlus size={14} />暂存所选</button>
        <button className="text-button discard-all-action" disabled={busy || selectionConflict} title={selectionConflict ? '请先解决所选文件的冲突' : '预览并撤回所选文件的未暂存更改'} onClick={() => onDiscard(chosen.map(file => file.path), 'selection')}><IconTrash size={14} />撤回所选</button>
      </>}
      <button className="icon-button" aria-label="清除文件选择" onClick={() => { setSelection({ staged: false, paths: [] }); anchor.current = null; }}><IconX size={14} /></button>
    </div>}
    <div className="file-groups">
      <div className="file-group-label"><button className="file-group-toggle" aria-label={`${collapsedGroups.pending ? '展开' : '折叠'}未暂存文件`} aria-expanded={!collapsedGroups.pending} aria-controls="unstaged-file-list" onClick={() => setCollapsedGroups(current => ({ ...current, pending: !current.pending }))}><IconChevronRight size={16} stroke={2} /><span>未暂存</span><b>{pending.length}</b></button><div className="file-group-actions"><button className="discard-all-action" title={pending.some(f => f.conflicted) ? '请先解决冲突文件' : `撤回全部未暂存更改（${pending.length} 个文件）`} aria-label="全部撤回" disabled={!pending.length || pending.some(f => f.conflicted) || busy} onClick={() => onDiscard(pending.map(f => f.path), 'all')}><IconTrash size={15} />全部撤回</button><button title="暂存全部非冲突文件" aria-label="暂存全部文件" disabled={!pending.some(f => !f.conflicted) || busy} onClick={() => onStage(pending.filter(f => !f.conflicted).map(f => f.path))}><IconPlus size={15} />全部暂存</button></div></div>
      <div id="unstaged-file-list" hidden={collapsedGroups.pending}>{pending.filter(matches).map(f => row(f, false))}</div>
      <div className="file-group-label staged-label"><button className="file-group-toggle" aria-label={`${collapsedGroups.staged ? '展开' : '折叠'}已暂存文件`} aria-expanded={!collapsedGroups.staged} aria-controls="staged-file-list" onClick={() => setCollapsedGroups(current => ({ ...current, staged: !current.staged }))}><IconChevronRight size={16} stroke={2} /><span>已暂存</span><b>{staged.length}</b></button><div className="file-group-actions"><button title="取消全部暂存" aria-label="取消全部暂存" disabled={!staged.length || busy} onClick={() => onUnstage(staged.map(f => f.path))}><IconMinus size={15} />取消暂存</button></div></div>
      <div id="staged-file-list" hidden={collapsedGroups.staged}>{staged.filter(matches).map(f => row(f, true))}</div>
      {!snapshot.files.length && <div className="clean-state"><IconCircleCheck size={28} stroke={1.3} /><strong>工作区干净</strong><span>没有未提交的更改</span></div>}
      {filter && !snapshot.files.some(matches) && <div className="empty-inline">没有匹配的文件</div>}
    </div>
    <div className="commit-form">
      <label htmlFor="commit-message">提交信息</label>
      {pushing && (
        <div className="push-progress-bar" role="status">
          <IconLoader2 size={14} className="spin" aria-hidden="true" />
          <span title={activeOperation?.label}>{activeOperation?.label || '正在推送当前分支…'}</span>
          {onCancelPush && activeOperation?.cancellable && (
            <button type="button" className="text-button push-cancel-button" disabled={activeOperation.cancelling} onClick={onCancelPush}>
              {activeOperation.cancelling ? '取消中…' : '取消'}
            </button>
          )}
        </div>
      )}
      <div className={`commit-composer${expandedComposer ? ' expanded' : ''}`}>
        <textarea ref={textarea} id="commit-message" aria-label="提交信息" placeholder="描述本次更改…" value={message} disabled={generatingCommitMessage} onChange={e => onMessageChange(e.target.value)} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void submit(); } }} />
        <div className="commit-actions">
          <button className="icon-button generate-commit-message" aria-label="AI 生成提交信息" title={busy ? activeOperation?.label : staged.length ? '根据已暂存差异生成提交信息' : '请先暂存要提交的文件'} disabled={!staged.length || busy || generatingCommitMessage} aria-busy={generatingCommitMessage} onClick={onGenerateCommitMessage}>{generatingCommitMessage ? <IconLoader2 size={16} className="spin" /> : <IconSparkles size={16} />}</button>
          {showPush && (
            <button className="primary-button icon-button push-commit-button" aria-label="推送当前分支" title={busy ? activeOperation?.label : pushTitle} disabled={busy || !canPush} aria-busy={pushing} onClick={() => { setJustCommitted(false); onPush(); }}>{pushing ? <IconLoader2 size={16} className="spin" /> : <IconArrowUp size={16} />}</button>
          )}
          {showCommit && (
            <button className="primary-button icon-button commit-button" aria-label="提交更改" title={commitReason || `提交已暂存的更改（${staged.length}）· Ctrl Enter`} disabled={Boolean(commitReason)} aria-busy={committing} onClick={() => { void submit(); }}>{committing ? <IconLoader2 size={16} className="spin" /> : <IconCheck size={16} />}</button>
          )}
        </div>
      </div>
    </div>
    {menu && <ContextMenu x={menu.x} y={menu.y} label="变更文件操作" onClose={() => setMenu(null)}>
      <div className="context-menu-heading">{menu.path}</div>
      <button type="button" role="menuitem" onClick={() => { void executeMenuAction(menu.path, 'reveal'); }}><IconFolderOpen size={16} />打开文件所在位置</button>
      {onHistory && <button type="button" role="menuitem" onClick={() => { setMenu(null); onHistory(menu.path); }}><IconHistory size={16} />查看文件历史</button>}
      <button type="button" role="menuitem" onClick={() => { void executeMenuAction(menu.path, 'absolute'); }}><IconLink size={16} />复制文件绝对路径</button>
      <button type="button" role="menuitem" onClick={() => { void executeMenuAction(menu.path, 'relative'); }}><IconLink size={16} />复制文件路径</button>
    </ContextMenu>}
  </div>;
}
