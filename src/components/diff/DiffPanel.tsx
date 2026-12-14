import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconColumns2, IconCode, IconCopy, IconFileCode, IconLoader2, IconTextWrap, IconX } from '@tabler/icons-react';
import { git, isDesktop, type DiffBlock, type FileBlame, type RepositorySnapshot } from '../../services/git';
import { ExpandedDiff } from './ExpandedDiff';
import { isCombinedDiff, UnifiedDiff } from './UnifiedDiff';
import { countDiffChanges } from './model';
import { DiffFileActions, type DiffActions } from './DiffFileActions';
import { DiffFileNavigation } from './DiffNavigation';
import { createBlameLookup } from './LineBlame';
import { MediaDiff, MediaViewToolbar } from './MediaDiff';
import { diffVersions, mediaPreviewMime, useMediaDiff } from './useMediaDiff';
import '../panels.css';

type DiffState = { key: string; status: 'loading' | 'ready' | 'refreshing' | 'error'; diff?: string; error?: string };

export interface DiffHeaderSummary {
  added: number;
  removed: number;
  combined: boolean;
  diff: string;
  media: boolean;
}

export function DiffPanel({ snapshot, selected, staged, onStagedChange, onSelectFile, notify, headerManaged = false, wrap: controlledWrap, onWrapChange, expanded: controlledExpanded, onExpandedChange, onSummaryChange, ...actions }: DiffActions & {
  snapshot: RepositorySnapshot; selected: string | null; staged: boolean;
  onStagedChange: (value: boolean) => void; onSelectFile?: (path: string) => void;
  notify: (message: string, error?: boolean) => void;
  headerManaged?: boolean;
  wrap?: boolean; onWrapChange?: (value: boolean) => void;
  expanded?: boolean; onExpandedChange?: (value: boolean) => void;
  onSummaryChange?: (summary: DiffHeaderSummary) => void;
}) {
  const [result, setResult] = useState<DiffState | null>(null);
  const [blameResult, setBlameResult] = useState<{ key: string; data: FileBlame } | null>(null);
  const [internalWrap, setInternalWrap] = useState(false);
  const [internalExpanded, setInternalExpanded] = useState(false);
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const wrap = controlledWrap ?? internalWrap;
  const setWrap = onWrapChange ?? setInternalWrap;
  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = onExpandedChange ?? setInternalExpanded;
  const requestKey = JSON.stringify([snapshot.path, selected, staged]);
  const blameKey = JSON.stringify([requestKey, snapshot.head]);
  const selectedFile = snapshot.files.find(file => file.path === selected);
  const versions = diffVersions(selected ?? '', staged, selectedFile);
  const mimes = [mediaPreviewMime(versions.originalPath), mediaPreviewMime(versions.modifiedPath)];
  const preview = mimes.some(Boolean) && sourceKey !== requestKey;
  const media = useMediaDiff(snapshot, staged, versions, preview);
  const mediaSwitch = mimes.includes('image/svg+xml') ? {
    preview, toggle: () => setSourceKey(preview ? requestKey : null),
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
  useEffect(() => { if (!selected) setExpanded(false); }, [selected, setExpanded]);
  const current = result?.key === requestKey ? result : null;
  const diff = current?.diff ?? '';
  const hasResult = current?.diff !== undefined;
  const loading = Boolean(snapshot.path && selected && (!current || current.status === 'loading' || current.status === 'refreshing'));
  const error = current?.error ?? '';
  const showLoading = loading && !hasResult && !error;
  const combined = isCombinedDiff(diff);
  const { added, removed } = countDiffChanges(diff);
  useEffect(() => {
    onSummaryChange?.({ added, removed, combined, diff, media: preview });
  }, [added, removed, combined, diff, preview, onSummaryChange]);
  const files = snapshot.files.filter(file => staged ? file.staged : file.unstaged || file.untracked || file.conflicted);
  const discardBlock = selected && !staged && hasResult && selectedFile?.unstaged && !selectedFile.conflicted && selectedFile.worktreeStatus !== 'R'
    ? (block: DiffBlock) => actions.onDiscardBlock(selected, block) : undefined;
  return <div className="diff-content">
    {!headerManaged && <div className="diff-toolbar">
      <div className="diff-toolbar-main">
        <div className="segmented"><button className={!staged ? 'active' : ''} onClick={() => onStagedChange(false)}>工作区</button><button className={staged ? 'active' : ''} onClick={() => onStagedChange(true)}>暂存区</button></div>
        <div className="diff-file-path"><IconFileCode size={14} aria-hidden="true" /><span className="diff-file-name" title={selected ?? '选择一个文件以查看更改'}>{selected ? selected.split('/').pop() : '选择文件'}</span><DiffFileNavigation files={files} selected={selected} onSelect={onSelectFile} /></div>
      </div>
      <div className="diff-tools">{!media && <>{!combined && <><span className="diff-add">+{added}</span><span className="diff-remove">−{removed}</span></>}<i /><button className={`icon-button ${wrap ? 'active' : ''}`} aria-label="切换代码自动换行" title="自动换行" onClick={() => setWrap(!wrap)}><IconTextWrap size={16} /></button><button className="icon-button" disabled={!diff} title="复制 diff" aria-label="复制 diff" onClick={() => { void navigator.clipboard.writeText(diff).then(() => notify('Diff 已复制')).catch(() => notify('无法访问剪贴板', true)); }}><IconCopy size={16} /></button></>}<button className="icon-button" aria-label={media ? '展开媒体预览' : '展开代码差异'} title={media ? '全屏媒体预览' : '全屏左右比对'} disabled={!selected} onClick={() => setExpanded(true)}><IconColumns2 size={16} /></button></div>
    </div>}
    {selectedFile?.conflicted && !expanded && <DiffFileActions {...actions} file={selectedFile} staged={staged} />}
    {mediaSwitch && !expanded && <MediaViewToolbar {...mediaSwitch} />}
    {media ? !expanded && <MediaDiff media={media} /> : <div className={`code-scroll diff-code-scroll ${wrap ? 'wrap-code' : ''}`} aria-label="文件差异" aria-busy={loading}>
      {showLoading ? <div className="diff-empty"><IconLoader2 size={24} className="spin" /><span>正在读取差异…</span></div> : error && !hasResult ? <div className="diff-empty"><IconX size={24} /><span>{error}</span></div> : !selected || !diff ? <div className="diff-empty"><IconCode size={30} stroke={1.3} /><strong>{selected ? '没有差异' : '选择一个文件'}</strong><span>{selected ? '可切换到工作区或暂存区查看更改。' : '从左侧文件列表查看更改。'}</span></div> : <UnifiedDiff interactive key={requestKey} diff={diff} blame={blame} onDiscardBlock={discardBlock} discardBlockDisabled={actions.busy || Boolean(error)} />}
    </div>}
    {!media && error && hasResult && <div className="diff-footer diff-footer--error"><span className="diff-refresh-error" role="status" title={error}>刷新失败，显示上次差异</span></div>}
    {expanded && selected && createPortal(<ExpandedDiff {...actions} snapshot={snapshot} selected={selected} staged={staged} blame={blame} compactDiff={diff} compactHasResult={hasResult} compactLoading={loading} compactError={error} media={media} mediaSwitch={mediaSwitch} onStagedChange={onStagedChange} onSelectFile={onSelectFile} notify={notify} onClose={() => setExpanded(false)} />, document.body)}
  </div>;
}
