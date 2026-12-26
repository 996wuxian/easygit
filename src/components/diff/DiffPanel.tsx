import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowBackUp, IconColumns2, IconCode, IconCopy, IconFileCode, IconGitCommit, IconHistory, IconLoader2, IconTextWrap, IconX } from '@tabler/icons-react';
import { git, isDesktop, type DiffBlock, type FileBlame, type FileHistoryEntry, type RepositorySnapshot } from '../../services/git';
import { ExpandedDiff } from './ExpandedDiff';
import { isCombinedDiff, UnifiedDiff } from './UnifiedDiff';
import { countDiffChanges } from './model';
import { DiffFileActions, type DiffActions } from './DiffFileActions';
import { DiffFileNavigation } from './DiffNavigation';
import { FileHistorySidebar, formatHistoryDate, shortCommitHash } from './FileHistorySidebar';
import { createBlameLookup } from './LineBlame';
import { MediaDiff, MediaViewToolbar } from './MediaDiff';
import { hasPreviewSource, useHistoryPreview, diffVersions, mediaPreviewMime, useMediaDiff } from './useMediaDiff';
import '../panels.css';

type DiffState = { key: string; status: 'loading' | 'ready' | 'refreshing' | 'error'; diff?: string; error?: string };
type CommitPatchState = { key: string; status: 'loading' | 'ready' | 'error'; diff?: string; error?: string };

export interface DiffHeaderSummary {
  added: number;
  removed: number;
  combined: boolean;
  diff: string;
  media: boolean;
}

export function DiffPanel({ snapshot, selected, staged, onStagedChange, onSelectFile, notify, headerManaged = false, wrap: controlledWrap, onWrapChange, expanded: controlledExpanded, onExpandedChange, historyOpen: controlledHistoryOpen, onHistoryOpenChange, historyCommit: controlledHistoryCommit, onHistoryCommitChange, onSummaryChange, ...actions }: DiffActions & {
  snapshot: RepositorySnapshot; selected: string | null; staged: boolean;
  onStagedChange: (value: boolean) => void; onSelectFile?: (path: string) => void;
  notify: (message: string, error?: boolean) => void;
  headerManaged?: boolean;
  wrap?: boolean; onWrapChange?: (value: boolean) => void;
  expanded?: boolean; onExpandedChange?: (value: boolean) => void;
  historyOpen?: boolean; onHistoryOpenChange?: (value: boolean) => void;
  historyCommit?: { scope: string; entry: FileHistoryEntry } | null;
  onHistoryCommitChange?: (value: { scope: string; entry: FileHistoryEntry } | null) => void;
  onSummaryChange?: (summary: DiffHeaderSummary) => void;
}) {
  const [result, setResult] = useState<DiffState | null>(null);
  const [blameResult, setBlameResult] = useState<{ key: string; data: FileBlame } | null>(null);
  const [internalWrap, setInternalWrap] = useState(false);
  const [internalExpanded, setInternalExpanded] = useState(false);
  const [internalHistoryOpen, setInternalHistoryOpen] = useState(false);
  const [internalHistoryCommit, setInternalHistoryCommit] = useState<{ scope: string; entry: FileHistoryEntry } | null>(null);
  const [commitPatch, setCommitPatch] = useState<CommitPatchState | null>(null);
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const wrap = controlledWrap ?? internalWrap;
  const setWrap = onWrapChange ?? setInternalWrap;
  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = onExpandedChange ?? setInternalExpanded;
  const historyOpen = controlledHistoryOpen ?? internalHistoryOpen;
  const setHistoryOpen = onHistoryOpenChange ?? setInternalHistoryOpen;
  const selectedHistory = controlledHistoryCommit !== undefined ? controlledHistoryCommit : internalHistoryCommit;
  const setSelectedHistory = onHistoryCommitChange ?? setInternalHistoryCommit;
  const requestKey = JSON.stringify([snapshot.path, selected, staged]);
  const activeCommit = selected && selectedHistory?.scope === requestKey ? selectedHistory.entry : null;
  const viewingHistory = Boolean(activeCommit);
  const historyPreview = useHistoryPreview(snapshot.path, activeCommit, !expanded);
  const commitRequestKey = activeCommit ? JSON.stringify([snapshot.path, activeCommit.hash, activeCommit.path]) : null;
  const blameKey = JSON.stringify([requestKey, snapshot.head]);
  const selectedFile = snapshot.files.find(file => file.path === selected);
  const versions = diffVersions(selected ?? '', staged, selectedFile);
  const mimes = [mediaPreviewMime(versions.originalPath), mediaPreviewMime(versions.modifiedPath)];
  const preview = mimes.some(Boolean) && sourceKey !== requestKey;
  const media = useMediaDiff(snapshot, staged, versions, preview);
  const mediaSwitch = mimes.some(hasPreviewSource) ? {
    preview,
    toggle: () => setSourceKey(preview ? requestKey : null),
    kind: (mimes.some(mime => mime === 'text/markdown') ? 'markdown' : 'media') as 'markdown' | 'media',
  } : undefined;
  useEffect(() => {
    let cancelled = false;
    if (!snapshot.path || !selected || preview) { setResult(null); return; }
    // Keep the same file visible during a background refresh, including an empty diff.
    setResult(current => current?.key === requestKey
      ? { ...current, status: current.diff !== undefined ? 'refreshing' : 'loading' }
      : { key: requestKey, status: 'loading' });
    void git.diff(snapshot.path, selected, staged).then(diff => {
      if (!cancelled) setResult({ key: requestKey, status: 'ready', diff });
    }).catch(error => {
      if (!cancelled) setResult(current => ({ ...(current?.key === requestKey ? current : { key: requestKey }), status: 'error', error: String(error) }));
    });
    return () => { cancelled = true; };
  }, [snapshot, selected, staged, requestKey, preview]);
  useEffect(() => {
    if (historyPreview.preview || !activeCommit || !commitRequestKey || expanded) return;
    let cancelled = false;
    setCommitPatch({ key: commitRequestKey, status: 'loading' });
    void git.commitDiff(snapshot.path, activeCommit.hash, activeCommit.path).then(diff => {
      if (!cancelled) setCommitPatch({ key: commitRequestKey, status: 'ready', diff });
    }).catch(error => {
      if (!cancelled) setCommitPatch({ key: commitRequestKey, status: 'error', error: String(error) });
    });
    return () => { cancelled = true; };
  }, [historyPreview.preview, snapshot.path, activeCommit, commitRequestKey, expanded]);
  const visibleMedia = viewingHistory ? historyPreview.media : media;
  const visibleSwitch = viewingHistory ? historyPreview.toggle : mediaSwitch;
  useEffect(() => {
    if (!snapshot.path || !selected || preview) { setBlameResult(null); return; }
    let cancelled = false;
    let settled = false;
    void git.blame(snapshot.path, selected, staged).then(data => {
      settled = true;
      if (!cancelled) setBlameResult({ key: blameKey, data });
    }).catch(() => {
      settled = true;
      if (!cancelled) setBlameResult(null);
    });
    return () => {
      cancelled = true;
      if (!settled && isDesktop()) void git.cancelBlame(snapshot.path).catch(() => {});
    };
  }, [snapshot, selected, staged, blameKey, preview]);
  const blameData = blameResult?.key === blameKey ? blameResult.data : null;
  const blame = useMemo(() => blameData ? {
    original: createBlameLookup(blameData.original),
    modified: createBlameLookup(blameData.modified),
  } : undefined, [blameData]);
  useEffect(() => { if (!selected) { setExpanded(false); setHistoryOpen(false); } }, [selected, setExpanded, setHistoryOpen]);
  const current = result?.key === requestKey ? result : null;
  const diff = current?.diff ?? '';
  const hasResult = current?.diff !== undefined;
  const loading = Boolean(snapshot.path && selected && (!current || current.status === 'loading' || current.status === 'refreshing'));
  const error = current?.error ?? '';
  const showLoading = loading && !hasResult && !error;
  const combined = isCombinedDiff(diff);
  const liveStats = countDiffChanges(diff);

  const currentHistoryPatch = commitRequestKey && commitPatch?.key === commitRequestKey ? commitPatch : null;
  const historyDiff = currentHistoryPatch?.diff ?? '';
  const historyHasResult = currentHistoryPatch?.diff !== undefined;
  const historyLoading = Boolean(activeCommit && (!currentHistoryPatch || currentHistoryPatch.status === 'loading'));
  const historyError = currentHistoryPatch?.error ?? '';
  const historyStats = countDiffChanges(historyDiff);

  const activeDiff = viewingHistory ? historyDiff : diff;
  const activeHasResult = viewingHistory ? historyHasResult : hasResult;
  const activeLoading = viewingHistory ? historyLoading : loading;
  const activeError = viewingHistory ? historyError : error;
  const activeShowLoading = viewingHistory ? historyLoading && !historyHasResult && !historyError : showLoading;
  const activeCombined = viewingHistory ? isCombinedDiff(historyDiff) : combined;
  const { added, removed } = viewingHistory ? historyStats : liveStats;
  const showingPreview = Boolean(visibleMedia);

  useEffect(() => {
    onSummaryChange?.({ added, removed, combined: activeCombined, diff: activeDiff, media: showingPreview });
  }, [added, removed, activeCombined, activeDiff, showingPreview, onSummaryChange]);
  const files = snapshot.files.filter(file => staged ? file.staged : file.unstaged || file.untracked || file.conflicted);
  const discardBlock = !viewingHistory && selected && !staged && hasResult && selectedFile?.unstaged && !selectedFile.conflicted && selectedFile.worktreeStatus !== 'R'
    ? (block: DiffBlock) => actions.onDiscardBlock(selected, block) : undefined;
  const activeShortHash = activeCommit ? shortCommitHash(activeCommit.hash) : '';
  const viewKey = viewingHistory && commitRequestKey ? commitRequestKey : requestKey;

  return <div className="diff-content">
    {!headerManaged && <div className="diff-toolbar">
      <div className="diff-toolbar-main">
        <div className="segmented"><button className={!viewingHistory && !staged ? 'active' : ''} onClick={() => { setSelectedHistory(null); onStagedChange(false); }}>工作区</button><button className={!viewingHistory && staged ? 'active' : ''} onClick={() => { setSelectedHistory(null); onStagedChange(true); }}>暂存区</button></div>
        <div className="diff-file-path"><IconFileCode size={14} aria-hidden="true" /><span className="diff-file-name" title={selected ?? '选择一个文件以查看更改'}>{selected ? selected.split('/').pop() : '选择文件'}</span><DiffFileNavigation files={files} selected={selected} onSelect={onSelectFile} /></div>
      </div>
      <div className="diff-tools">{!showingPreview && <>{!activeCombined && <><span className="diff-add">+{added}</span><span className="diff-remove">−{removed}</span></>}<i /><button className={`icon-button ${wrap ? 'active' : ''}`} aria-label="切换代码自动换行" title="自动换行" onClick={() => setWrap(!wrap)}><IconTextWrap size={16} /></button><button className="icon-button" disabled={!activeDiff} title="复制 diff" aria-label="复制 diff" onClick={() => { void navigator.clipboard.writeText(activeDiff).then(() => notify('Diff 已复制')).catch(() => notify('无法访问剪贴板', true)); }}><IconCopy size={16} /></button></>}<button className={`icon-button ${historyOpen ? 'active' : ''}`} aria-pressed={historyOpen} aria-label="文件历史" title="查看当前文件的历史改动" disabled={!selected} onClick={() => setHistoryOpen(!historyOpen)}><IconHistory size={16} /></button><button className="icon-button" aria-label={media ? '展开媒体预览' : '展开代码差异'} title={media ? '全屏媒体预览' : '全屏左右比对'} disabled={!selected} onClick={() => setExpanded(true)}><IconColumns2 size={16} /></button></div>
    </div>}
    {activeCommit && !expanded && <div className="diff-file-actions diff-history-banner">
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
    </div>}
    {!viewingHistory && selectedFile?.conflicted && !expanded && <DiffFileActions {...actions} file={selectedFile} staged={staged} />}
    {visibleSwitch && !expanded && <MediaViewToolbar {...visibleSwitch} />}
    <div className="diff-panel-body">
      {historyOpen && selected && !expanded && <FileHistorySidebar
        repository={snapshot.path}
        head={snapshot.head}
        file={selected}
        staged={staged}
        currentStats={preview ? undefined : liveStats}
        selectedCommit={activeCommit}
        onSelectCommit={entry => setSelectedHistory(entry ? { scope: requestKey, entry } : null)}
        onInspectFullSource={entry => { setSelectedHistory(entry ? { scope: requestKey, entry } : null); setExpanded(true); }}
        onClose={() => setHistoryOpen(false)}
      />}
      <div className="diff-panel-main">
        {visibleMedia ? !expanded && <MediaDiff media={visibleMedia} /> : <div className={`code-scroll diff-code-scroll ${wrap ? 'wrap-code' : ''}`} aria-label="文件差异" aria-busy={activeLoading}>
          {activeShowLoading ? <div className="diff-empty"><IconLoader2 size={24} className="spin" /><span>{viewingHistory ? '正在读取历史差异…' : '正在读取差异…'}</span></div> : activeError && !activeHasResult ? <div className="diff-empty"><IconX size={24} /><span>{activeError}</span></div> : !selected || !activeDiff ? <div className="diff-empty"><IconCode size={30} stroke={1.3} /><strong>{selected ? '没有差异' : '选择一个文件'}</strong><span>{viewingHistory ? '该提交没有此文件的文本差异。' : selected ? '可切换到工作区或暂存区查看更改。' : '从左侧文件列表查看更改。'}</span></div> : <UnifiedDiff interactive key={viewKey} diff={activeDiff} blame={viewingHistory ? undefined : blame} onDiscardBlock={discardBlock} discardBlockDisabled={actions.busy || Boolean(activeError)} />}
        </div>}
      </div>
    </div>
    {!viewingHistory && !media && error && hasResult && <div className="diff-footer diff-footer--error"><span className="diff-refresh-error" role="status" title={error}>刷新失败，显示上次差异</span></div>}
    {expanded && selected && createPortal(<ExpandedDiff {...actions} snapshot={snapshot} selected={selected} staged={staged} blame={blame} compactDiff={diff} compactHasResult={hasResult} compactLoading={loading} compactError={error} media={media} mediaSwitch={mediaSwitch} initialHistoryOpen={historyOpen} initialCommit={activeCommit} onStagedChange={onStagedChange} onSelectFile={onSelectFile} notify={notify} onClose={() => setExpanded(false)} />, document.body)}
  </div>;
}
