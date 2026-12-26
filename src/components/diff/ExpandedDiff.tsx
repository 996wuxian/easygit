import { useEffect, useState } from 'react';
import { IconArrowBackUp, IconCopy, IconFileCode, IconGitCommit, IconHistory, IconLoader2, IconTextWrap, IconX } from '@tabler/icons-react';
import { git, type DiffBlock, type FileComparison, type FileHistoryEntry, type RepositorySnapshot } from '../../services/git';
import { Dialog } from '../Dialog';
import { ComparisonFileSelect } from './ComparisonFileSelect';
import { SplitDiff } from './SplitDiff';
import { UnifiedDiff } from './UnifiedDiff';
import { DiffFileNavigation } from './DiffNavigation';
import { MediaDiff, MediaViewToolbar, type MediaViewSwitch } from './MediaDiff';
import { useHistoryPreview, diffVersions, type MediaDiffState } from './useMediaDiff';
import { countDiffChanges } from './model';
import { DiffFileActions, type DiffActions } from './DiffFileActions';
import { FileHistorySidebar, formatHistoryDate, shortCommitHash } from './FileHistorySidebar';
import type { DiffBlame } from './LineBlame';
import './diff.css';

type ComparisonState = { key: string; status: 'loading' | 'ready' | 'refreshing' | 'error'; data?: FileComparison; error?: string };
type CommitDiffState = {
  key: string;
  status: 'loading' | 'ready';
  comparison?: FileComparison;
  comparisonError?: string;
  patch?: string;
  patchError?: string;
};

export function ExpandedDiff({ snapshot, selected, staged, blame, compactDiff, compactHasResult = Boolean(compactDiff), compactLoading, compactError, media, mediaSwitch, initialHistoryOpen = false, initialCommit = null, onStagedChange, onSelectFile, onClose, notify, ...actions }: DiffActions & {
  snapshot: RepositorySnapshot; selected: string; staged: boolean;
  blame?: DiffBlame;
  compactDiff: string; compactLoading: boolean; compactError: string;
  compactHasResult?: boolean;
  media?: MediaDiffState; mediaSwitch?: MediaViewSwitch;
  initialHistoryOpen?: boolean;
  initialCommit?: FileHistoryEntry | null;
  onStagedChange: (staged: boolean) => void; onSelectFile?: (path: string) => void;
  onClose: () => void; notify: (message: string, error?: boolean) => void;
}) {
  const [mode, setMode] = useState<'split' | 'unified'>('split');
  const [wrap, setWrap] = useState(false);
  const requestKey = JSON.stringify([snapshot.path, selected, staged]);
  const [historyOpen, setHistoryOpen] = useState(initialHistoryOpen);
  const [selectedHistory, setSelectedHistory] = useState<{ scope: string; entry: FileHistoryEntry } | null>(() =>
    initialCommit ? { scope: requestKey, entry: initialCommit } : null);
  const [result, setResult] = useState<ComparisonState | null>(null);
  const [commitDiff, setCommitDiff] = useState<CommitDiffState | null>(null);
  const activeCommit = selectedHistory?.scope === requestKey ? selectedHistory.entry : null;
  const viewingHistory = Boolean(activeCommit);
  const historyPreview = useHistoryPreview(snapshot.path, activeCommit);
  const visibleMedia = viewingHistory ? historyPreview.media : media;
  const visibleSwitch = viewingHistory ? historyPreview.toggle : mediaSwitch;
  const commitRequestKey = activeCommit
    ? JSON.stringify([snapshot.path, activeCommit.hash, activeCommit.before, activeCommit.after, activeCommit.path])
    : null;
  const showingMedia = Boolean(media);
  const showingPreview = Boolean(visibleMedia);
  useEffect(() => {
    if (showingMedia) { setResult(null); return; }
    let cancelled = false;
    setResult(current => current?.key === requestKey
      ? { ...current, status: current.data ? 'refreshing' : 'loading' }
      : { key: requestKey, status: 'loading' });
    void git.comparison(snapshot.path, selected, staged).then(data => {
      if (!cancelled) setResult({ key: requestKey, status: 'ready', data });
    }).catch(error => {
      if (!cancelled) setResult(current => ({ ...(current?.key === requestKey ? current : { key: requestKey }), status: 'error', error: String(error) }));
    });
    return () => { cancelled = true; };
  }, [snapshot, selected, staged, requestKey, showingMedia]);
  useEffect(() => {
    if (historyPreview.preview || !activeCommit || !commitRequestKey) return;
    let cancelled = false;
    setCommitDiff({ key: commitRequestKey, status: 'loading' });
    void Promise.allSettled([
      git.fileHistoryComparison(snapshot.path, activeCommit.before, activeCommit.after, null),
      git.commitDiff(snapshot.path, activeCommit.hash, activeCommit.path),
    ]).then(([comparisonOutcome, patchOutcome]) => {
      if (cancelled) return;
      setCommitDiff({
        key: commitRequestKey,
        status: 'ready',
        comparison: comparisonOutcome.status === 'fulfilled' ? comparisonOutcome.value : undefined,
        comparisonError: comparisonOutcome.status === 'rejected' ? String(comparisonOutcome.reason) : undefined,
        patch: patchOutcome.status === 'fulfilled' ? patchOutcome.value : undefined,
        patchError: patchOutcome.status === 'rejected' ? String(patchOutcome.reason) : undefined,
      });
    });
    return () => { cancelled = true; };
  }, [historyPreview.preview, snapshot.path, activeCommit, commitRequestKey]);
  useEffect(() => {
    const guard = (event: KeyboardEvent) => {
      const topDialog = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).at(-1);
      if (topDialog && !topDialog.classList.contains('diff-fullscreen-dialog')) return;
      const editing = event.target instanceof HTMLElement && Boolean(event.target.closest('input, textarea, [contenteditable="true"]'));
      if (((event.ctrlKey || event.metaKey) && ['k', 'o'].includes(event.key.toLowerCase())) || event.key === '/' && !editing) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', guard, true);
    return () => window.removeEventListener('keydown', guard, true);
  }, []);

  const current = result?.key === requestKey ? result : null;
  const comparison = current?.data;
  const loading = !current || current.status === 'loading' || current.status === 'refreshing';
  const error = current?.error ?? '';
  const currentCommit = commitRequestKey && commitDiff?.key === commitRequestKey ? commitDiff : null;
  const historyLoading = Boolean(activeCommit && (!currentCommit || currentCommit.status === 'loading'));

  const selectedFile = snapshot.files.find(file => file.path === selected);
  const { originalPath, originalLabel, modifiedLabel } = diffVersions(selected, staged, selectedFile);
  const activeDiff = viewingHistory ? currentCommit?.patch ?? '' : compactDiff;
  const activeComparison = viewingHistory ? currentCommit?.comparison : comparison;
  const activeSplitError = viewingHistory ? currentCommit?.comparisonError ?? '' : error;
  const activeUnifiedError = viewingHistory ? currentCommit?.patchError ?? '' : compactError;
  const activeUnifiedHasResult = viewingHistory ? Boolean(currentCommit?.status === 'ready' && !currentCommit.patchError) : compactHasResult;
  const activeLoading = viewingHistory ? historyLoading : (mode === 'split' ? loading : compactLoading);
  const liveStats = countDiffChanges(mode === 'split' && comparison ? comparison.diff : compactDiff);
  const { added, removed } = viewingHistory
    ? countDiffChanges(mode === 'split' && activeComparison ? activeComparison.diff : activeDiff)
    : liveStats;
  const discardBlock = !viewingHistory && !staged && selectedFile?.unstaged && !selectedFile.conflicted && selectedFile.worktreeStatus !== 'R'
    && (mode === 'split' ? comparison && !comparison.binary : compactHasResult)
    ? (block: DiffBlock) => actions.onDiscardBlock(selected, block) : undefined;
  const files = snapshot.files.filter(file => staged ? file.staged : file.unstaged || file.untracked || file.conflicted);
  const refreshError = !viewingHistory && (mode === 'split' ? comparison && error : compactHasResult && compactError);
  const activeShortHash = activeCommit ? shortCommitHash(activeCommit.hash) : '';
  const splitOriginalLabel = viewingHistory
    ? (activeCommit?.before ? '提交前' : '初始提交')
    : originalLabel;
  const splitModifiedLabel = viewingHistory ? `提交 · ${activeShortHash}` : modifiedLabel;
  const splitOriginalPath = viewingHistory && activeCommit
    ? activeCommit.oldPath ?? activeCommit.path
    : originalPath;
  const splitModifiedPath = viewingHistory && activeCommit
    ? activeCommit.path
    : selected;
  const viewKey = viewingHistory && commitRequestKey ? commitRequestKey : requestKey;
  const activeBlame = viewingHistory ? undefined : blame;

  return <Dialog title="代码差异 · 全屏" className="diff-fullscreen-dialog" hideHeading onClose={onClose}>
    <div className="expanded-diff-toolbar">
      <ComparisonFileSelect files={files} selected={selected} onSelect={onSelectFile} />
      <DiffFileNavigation files={files} selected={selected} onSelect={onSelectFile} />
      <div className="diff-toolbar">
        <div className="segmented"><button className={!viewingHistory && !staged ? 'active' : ''} onClick={() => { setSelectedHistory(null); onStagedChange(false); }}>工作区</button><button className={!viewingHistory && staged ? 'active' : ''} onClick={() => { setSelectedHistory(null); onStagedChange(true); }}>暂存区</button></div>
        {!showingPreview && <div className="segmented comparison-modes"><button className={mode === 'split' ? 'active' : ''} onClick={() => setMode('split')}>左右比对</button><button className={mode === 'unified' ? 'active' : ''} onClick={() => setMode('unified')}>统一视图</button></div>}
        <button type="button" className={`diff-history-toggle ${historyOpen ? 'active' : ''}`} aria-pressed={historyOpen} aria-label="文件历史" title="查看当前文件的历史改动" onClick={() => setHistoryOpen(open => !open)}><IconHistory size={15} aria-hidden="true" /><span>文件历史</span></button>
        <div className="diff-tools">{!showingPreview && <><span className="diff-add">+{added}</span><span className="diff-remove">−{removed}</span>
          {mode === 'unified' && <button className={`icon-button ${wrap ? 'active' : ''}`} aria-label="切换代码自动换行" title="自动换行" onClick={() => setWrap(value => !value)}><IconTextWrap size={16} /></button>}
          <button className="icon-button" aria-label="复制 diff" title="复制 diff" disabled={!activeDiff} onClick={() => { void navigator.clipboard.writeText(activeDiff).then(() => notify('Diff 已复制')).catch(() => notify('无法访问剪贴板', true)); }}><IconCopy size={16} /></button></>}
          <button className="icon-button" aria-label="退出全屏差异" title="退出全屏（Esc）" onClick={onClose}><IconX size={18} /></button>
        </div>
      </div>
    </div>
    {activeCommit ? <div className="diff-file-actions diff-history-banner">
      <div className="diff-history-banner-info">
        <IconGitCommit size={15} aria-hidden="true" />
        <code>{activeShortHash}</code>
        <strong title={activeCommit.subject}>{activeCommit.subject || '无提交说明'}</strong>
        <span className="diff-history-banner-meta">{activeCommit.author} · {formatHistoryDate(activeCommit.date).full}{activeCommit.oldPath ? ` · ${activeCommit.oldPath} → ${activeCommit.path}` : ''}</span>
      </div>
      <div className="diff-history-banner-actions">
        <button type="button" className="icon-button" aria-label="复制历史提交 SHA" title="复制完整 SHA" onClick={() => { void navigator.clipboard.writeText(activeCommit.hash).then(() => notify('Commit SHA 已复制')).catch(() => notify('无法访问剪贴板', true)); }}><IconCopy size={14} /></button>
        <button type="button" className="text-button" onClick={() => setSelectedHistory(null)}><IconArrowBackUp size={14} />返回当前更改</button>
      </div>
    </div> : <DiffFileActions {...actions} file={selectedFile} staged={staged} />}
    {visibleSwitch && <MediaViewToolbar {...visibleSwitch} />}
    <div className="expanded-diff-body">
      {historyOpen && <FileHistorySidebar
        repository={snapshot.path}
        head={snapshot.head}
        file={selected}
        staged={staged}
        currentStats={showingMedia ? undefined : liveStats}
        selectedCommit={activeCommit}
        onSelectCommit={entry => setSelectedHistory(entry ? { scope: requestKey, entry } : null)}
        onInspectFullSource={entry => { setSelectedHistory(entry ? { scope: requestKey, entry } : null); setMode('split'); }}
        onClose={() => setHistoryOpen(false)}
      />}
      <div className="expanded-diff-main" aria-busy={!showingPreview && activeLoading}>
        {visibleMedia ? <MediaDiff media={visibleMedia} /> : mode === 'unified' ? <div className={`code-scroll diff-code-scroll ${wrap ? 'wrap-code' : ''}`}>
          {activeUnifiedError && !activeUnifiedHasResult ? <div className="diff-empty"><IconX size={24} /><span>{activeUnifiedError}</span></div> : activeLoading && !activeUnifiedHasResult ? <div className="diff-empty"><IconLoader2 className="spin" size={24} /><span>{viewingHistory ? '正在读取历史差异…' : '正在读取差异…'}</span></div> : activeDiff ? <UnifiedDiff interactive key={viewKey} diff={activeDiff} blame={activeBlame} onDiscardBlock={discardBlock} discardBlockDisabled={actions.busy || Boolean(activeUnifiedError)} /> : <div className="diff-empty"><span>{viewingHistory ? '该提交没有此文件的文本差异' : '当前分区没有差异'}</span></div>}
        </div> : activeSplitError && !activeComparison || activeComparison?.binary ? <div className="diff-empty"><IconFileCode size={28} /><span>{activeSplitError || '二进制或非 UTF-8 文件无法进行源码比对。'}</span><button className="text-button" onClick={() => setMode('unified')}>查看统一差异视图</button></div> : !activeComparison ? <div className="diff-empty"><IconLoader2 size={24} className="spin" /><span>{viewingHistory ? '正在读取历史源码…' : '正在读取完整源码…'}</span></div> : <SplitDiff interactive startAtFirstChange={viewingHistory} key={viewKey} comparison={activeComparison} blame={activeBlame} originalLabel={splitOriginalLabel} modifiedLabel={splitModifiedLabel} originalPath={splitOriginalPath} modifiedPath={splitModifiedPath} onDiscardBlock={discardBlock} discardBlockDisabled={actions.busy || Boolean(activeSplitError)} />}
      </div>
    </div>
    <div className="diff-footer"><span>{viewingHistory && activeCommit && !showingPreview ? `历史提交 · ${activeShortHash} · ${mode === 'split' ? '完整源码左右比对' : '统一差异视图'}` : showingPreview ? (visibleSwitch?.kind === 'markdown' ? '文档差异预览 · 支持统一/左右视图切换' : '媒体预览') : refreshError ? <span className="diff-refresh-error" role="status" title={String(refreshError)}>刷新失败，显示上次差异</span> : mode === 'split' ? '完整源码 · 左右同步滚动' : '统一差异视图'}</span><span><kbd>Esc</kbd>退出全屏</span></div>
  </Dialog>;
}
