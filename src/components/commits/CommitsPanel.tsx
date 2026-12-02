import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowDown, IconArrowUp, IconCloud, IconGitBranch, IconHistory, IconFlag, IconLoader2, IconX } from '@tabler/icons-react';
import type { CommitAction, GitCommit, RepositorySnapshot } from '../../services/git';
import { buildCommitGraph, cherryPickReason, commitGraphRowHeight, commitStatus } from './model';
import { CommitContextMenu } from './CommitContextMenu';
import { CommitActionDialog, type CommitDialogAction } from './CommitActionDialog';
import { CommitCompareDialog } from './CommitCompareDialog';
import { branchKey, useCommitHistory } from './useCommitHistory';
import { SelectMenu } from '../SelectMenu';
import { useOverflowTooltip } from '../OverflowTooltip';
import './commits.css';
import '../diff/inspection.css';

const commitDateTimeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false });
const commitShortDateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' });

function formatCommitDate(value: string): { full: string; short: string } {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { full: value, short: value };
  return { full: commitDateTimeFormat.format(date), short: commitShortDateFormat.format(date) };
}

export function CommitRefs({ commit }: { commit: GitCommit }) {
  return <span className="commit-refs">{commit.refs.map(ref => <span className={`commit-ref ${ref.remote ? 'remote' : 'local'}`} key={`${ref.name}-${ref.remote}`}>
    {ref.remote ? <IconCloud size={12} /> : <IconGitBranch size={12} />}<span>{ref.name}</span>
  </span>)}</span>;
}

export function CommitSyncCounts({ snapshot }: { snapshot: Pick<RepositorySnapshot, 'hasUpstream' | 'ahead' | 'behind'> }) {
  if (!snapshot.hasUpstream) return null;
  return <span className="commit-sync-counts" role="group" aria-label={`待推送 ${snapshot.ahead} 个提交，待拉取 ${snapshot.behind} 个提交`}>
    <span aria-hidden="true" title={`待推送 ${snapshot.ahead} 个提交`}><IconArrowUp size={12} />{snapshot.ahead}</span>
    <span aria-hidden="true" title={`待拉取 ${snapshot.behind} 个提交`}><IconArrowDown size={12} />{snapshot.behind}</span>
  </span>;
}

export function CommitsPanel({ snapshot, onSelect, busy, onAction, notify, onCherryPick, headerManaged = false, scope, search }: {
  snapshot: RepositorySnapshot; onSelect: (commit: GitCommit) => void; busy: boolean;
  onAction: (commit: GitCommit, expectedHead: string, expectedBranch: string, action: CommitAction) => Promise<boolean>;
  notify: (message: string, error?: boolean) => void;
  onCherryPick?: (commit: GitCommit, expectedHead: string, expectedBranch: string) => Promise<boolean>;
  headerManaged?: boolean;
  scope?: string;
  search?: string;
}) {
  const [menu, setMenu] = useState<{ commit: GitCommit; x: number; y: number } | null>(null);
  const [confirmation, setConfirmation] = useState<{ commit: GitCommit; action: CommitDialogAction; head: string; branch: string } | null>(null);
  const [compareBase, setCompareBase] = useState<GitCommit | null>(null);
  const [comparison, setComparison] = useState<{ base: GitCommit; target: GitCommit } | null>(null);
  useEffect(() => { setCompareBase(null); setComparison(null); }, [snapshot.path]);
  const runningRef = useRef(false);
  const overflow = useOverflowTooltip();
  useEffect(() => setMenu(null), [snapshot.path, snapshot.head]);
  const history = useCommitHistory(snapshot, headerManaged ? { scope, search } : undefined);
  const list = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const autoLoad = typeof IntersectionObserver !== 'undefined';
  const { loadMore, hasMore, loading, error } = history;
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [history.context]);
  useEffect(() => {
    const root = list.current;
    const end = sentinel.current;
    if (!autoLoad || !hasMore || loading || error || !root || !end) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        loadMore();
      }
    }, { root, rootMargin: '0px 0px 64px 0px' });
    observer.observe(end);
    return () => observer.disconnect();
  }, [autoLoad, hasMore, loading, error, loadMore]);
  const commits = history.commits;
  const graph = useMemo(() => buildCommitGraph(commits), [commits]);
  const commitsByHash = useMemo(() => new Map(commits.map(commit => [commit.hash, commit])), [commits]);
  return <div className="commits-content">
    {!headerManaged && <div className="history-tools"><SelectMenu className="history-branch-select" label="历史分支" listLabel="选择历史分支" value={history.scope} onChange={history.setScope}
      options={[{ value: 'current', label: '当前分支与上游', icon: <IconHistory size={16} aria-hidden="true" /> }, ...snapshot.branches.map(branch => ({ value: branchKey(branch), label: `${branch.remote ? '远程' : '本地'} · ${branch.name}`, icon: branch.remote ? <IconCloud size={16} aria-hidden="true" /> : <IconGitBranch size={16} aria-hidden="true" /> }))]} /><input aria-label="搜索提交信息" placeholder="搜索提交信息…" value={history.search} onChange={event => history.setSearch(event.target.value)} maxLength={120} /></div>}
    {compareBase && <div className="history-compare-base" role="status" onMouseEnter={event => overflow.show(event.currentTarget, `${compareBase.hash}\n${compareBase.subject}`, 'strong', 'compare-base')} onMouseLeave={overflow.hide} aria-describedby={overflow.describedBy('compare-base')}>
      <IconFlag size={14} /><div><span>对比基准 · <code>{compareBase.shortHash}</code></span><strong>{compareBase.subject}</strong><small>右键另一条提交，选择“与基准提交对比”</small></div>
      <button className="icon-button" aria-label="清除对比基准" onClick={() => { overflow.hide(); setCompareBase(null); }}><IconX size={15} /></button>
    </div>}
    <div className="history-list" ref={list} aria-busy={loading}>{commits.map((commit, index) => {
      const status = commitStatus(commit, snapshot.hasUpstream);
      const graphRow = graph.rows[index];
      const connections = [...graphRow.joins, ...graphRow.parents];
      const nodeY = commitGraphRowHeight / 2;
      const tip = commit.refs.length > 0;
      const merge = commit.parents.length > 1;
      const formattedDate = formatCommitDate(commit.date);
      const parents = merge ? commit.parents.map((hash, index) => {
        const parent = commitsByHash.get(hash);
        return `${index === 0 ? '主线父提交' : '合入父提交'} · ${parent?.shortHash ?? hash.slice(0, 8)}${parent ? ` ${parent.subject}` : ''}`;
      }) : [];
      const detail = [commit.subject, `${commit.author} · ${formattedDate.full}`, `${status.label} · ${commit.hash}`,
        ...commit.refs.map(ref => `${ref.remote ? '远程' : '本地'}：${ref.name}`), ...parents].join('\n');
      const showTooltip = (row: HTMLButtonElement) => overflow.show(row, detail, undefined, commit.hash);
      return <button className={`history-row ${status.kind}${compareBase?.hash === commit.hash ? ' compare-base' : ''}`} key={commit.hash} onClick={() => { overflow.hide(); onSelect(commit); }}
        aria-describedby={overflow.describedBy(commit.hash)}
        onMouseEnter={event => showTooltip(event.currentTarget)} onMouseLeave={overflow.hide}
        onFocus={event => showTooltip(event.currentTarget)} onBlur={overflow.hide}
        aria-haspopup="menu" onContextMenu={event => { event.preventDefault(); event.stopPropagation(); event.currentTarget.focus({ preventScroll: true }); overflow.hide(); setMenu({ commit, x: event.clientX, y: event.clientY }); }}
        onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault(); event.stopPropagation();
            const bounds = event.currentTarget.getBoundingClientRect();
            overflow.hide();
            setMenu({ commit, x: bounds.left + 24, y: bounds.bottom });
          }
        }}>
        <svg className="history-graph" width={graphRow.width} height={commitGraphRowHeight} aria-hidden="true">
          {graphRow.tracks.map(track => <path d={track.d} key={track.d} className="graph-track" data-branch-color={track.color} />)}
          {connections.filter(link => link.curved).map(link => <path d={link.d} key={link.d} className="graph-link-halo" />)}
          {connections.map(link => <path d={link.d} key={link.d} className="graph-link" data-branch-color={link.color} />)}
          {graphRow.continuations.map(link => <path d={link.d} key={link.d} className="graph-continuation" data-branch-color={link.color} />)}
          <circle cx={graphRow.x} cy={nodeY} r={tip ? 4.6 : merge ? 3.8 : 3.2} className={tip ? 'graph-node tip' : 'graph-node'} data-branch-color={graphRow.color} />
          {merge && <circle cx={graphRow.x} cy={nodeY} r={1.5} className="graph-merge-center" data-branch-color={graphRow.color} />}
        </svg>
        <span className="history-row-content"><span className="history-row-title"><strong>{commit.subject}</strong><CommitRefs commit={commit} /></span>
          <span className="history-row-meta"><span className="history-author">{commit.author}</span><time dateTime={commit.date}>{formattedDate.short}</time><span className={`commit-state ${status.kind}`}>{status.label}</span><code>{commit.shortHash}</code></span>
        </span>
      </button>;
    })}
    {!history.loaded && !history.filtered && snapshot.head && !commits.some(commit => commit.hash === snapshot.head) && <div className="history-range-note">本地 {snapshot.branch} 的指向不在最近 10 条记录中</div>}
    {!history.loaded && !history.filtered && snapshot.upstream && !commits.some(commit => commit.hash === snapshot.upstream?.hash) && <div className="history-range-note">{snapshot.upstream.name} 的指向不在最近 10 条记录中</div>}
    {error && <div className="history-range-note error-color" role="alert">{error}{history.retry && <button type="button" className="text-button" onClick={history.retry}>{history.stale ? '刷新历史' : '重试'}</button>}</div>}
    {!commits.length && !loading && !error && <div className="clean-state"><IconHistory size={28} stroke={1.3} /><strong>{history.filtered ? '没有匹配提交' : '暂无提交'}</strong><span>{history.filtered ? '试试其他关键词或分支' : '创建第一次提交后可查看记录'}</span></div>}
    {loading && <div className="history-load-status" role="status"><IconLoader2 className="spin" size={14} aria-hidden="true" />正在加载提交…</div>}
    {!loading && !error && !hasMore && history.loaded && commits.length > 0 && <div className="history-load-status">已显示全部提交</div>}
    {hasMore && !loading && !error && (autoLoad ? <div ref={sentinel} className="history-load-sentinel" aria-hidden="true" /> :
      <div className="history-load-status"><button type="button" className="text-button" onClick={loadMore}>加载更多提交</button></div>)}
    </div>
    {overflow.tooltip}
    {menu && <CommitContextMenu {...menu} snapshot={snapshot} busy={busy} onClose={() => setMenu(null)} onSelect={() => onSelect(menu.commit)} notify={notify}
      compareBase={compareBase} onMarkBase={() => setCompareBase(menu.commit)} onClearBase={() => setCompareBase(null)} onCompare={() => { if (compareBase) setComparison({ base: compareBase, target: menu.commit }); }}
      onCherryPick={onCherryPick ? () => { if (snapshot.head) setConfirmation({ commit: menu.commit, action: 'cherry-pick', head: snapshot.head, branch: snapshot.branch }); } : undefined}
      onAction={action => { if (snapshot.head) setConfirmation({ commit: menu.commit, action, head: snapshot.head, branch: snapshot.branch }); }} />}
    {confirmation && createPortal(<CommitActionDialog {...confirmation} busy={busy} stale={confirmation.head !== snapshot.head || confirmation.branch !== snapshot.branch}
      targetBranch={confirmation.branch} disabledReason={confirmation.action === 'cherry-pick' ? cherryPickReason(snapshot, confirmation.commit) : ''}
      onCancel={() => setConfirmation(null)} onConfirm={() => {
        if (runningRef.current || busy || confirmation.head !== snapshot.head || confirmation.branch !== snapshot.branch || (confirmation.action === 'cherry-pick' && cherryPickReason(snapshot, confirmation.commit))) return;
        runningRef.current = true;
        const operation = confirmation.action === 'cherry-pick'
          ? onCherryPick?.(confirmation.commit, confirmation.head, confirmation.branch) ?? Promise.resolve(false)
          : onAction(confirmation.commit, confirmation.head, confirmation.branch, confirmation.action);
        void operation
          .then(success => { if (success) setConfirmation(null); })
          .finally(() => { runningRef.current = false; });
      }} />, document.body)}
    {comparison && createPortal(<CommitCompareDialog path={snapshot.path} {...comparison} onClose={() => setComparison(null)} />, document.body)}
  </div>;
}
