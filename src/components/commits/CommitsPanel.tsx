import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowDown, IconArrowUp, IconChevronLeft, IconChevronRight, IconChevronsDown, IconCloud, IconGitBranch, IconHistory, IconFlag, IconRefresh, IconX } from '@tabler/icons-react';
import type { CommitAction, GitCommit, RepositorySnapshot } from '../../services/git';
import { buildCommitGraph, cherryPickReason, commitStatus } from './model';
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
  const commits = history.commits;
  const graph = useMemo(() => buildCommitGraph(commits), [commits]);
  return <div className="commits-content">
    {!headerManaged && <div className="history-tools"><SelectMenu className="history-branch-select" label="历史分支" listLabel="选择历史分支" value={history.scope} onChange={history.setScope}
      options={[{ value: 'current', label: '当前分支与上游', icon: <IconHistory size={16} aria-hidden="true" /> }, ...snapshot.branches.map(branch => ({ value: branchKey(branch), label: `${branch.remote ? '远程' : '本地'} · ${branch.name}`, icon: branch.remote ? <IconCloud size={16} aria-hidden="true" /> : <IconGitBranch size={16} aria-hidden="true" /> }))]} /><input aria-label="搜索提交信息" placeholder="搜索提交信息…" value={history.search} onChange={event => history.setSearch(event.target.value)} maxLength={120} /></div>}
    {compareBase && <div className="history-compare-base" role="status" onMouseEnter={event => overflow.show(event.currentTarget, `${compareBase.hash}\n${compareBase.subject}`, 'strong', 'compare-base')} onMouseLeave={overflow.hide} aria-describedby={overflow.describedBy('compare-base')}>
      <IconFlag size={14} /><div><span>对比基准 · <code>{compareBase.shortHash}</code></span><strong>{compareBase.subject}</strong><small>右键另一条提交，选择“与基准提交对比”</small></div>
      <button className="icon-button" aria-label="清除对比基准" onClick={() => { overflow.hide(); setCompareBase(null); }}><IconX size={15} /></button>
    </div>}
    <div className="history-list">{commits.map((commit, index) => {
      const status = commitStatus(commit, snapshot.hasUpstream);
      const formattedDate = formatCommitDate(commit.date);
      const detail = `${commit.subject}\n${commit.author} · ${formattedDate.full}\n${status.label} · ${commit.hash}${commit.refs.length ? `\n${commit.refs.map(ref => `${ref.remote ? '远程' : '本地'}：${ref.name}`).join('\n')}` : ''}`;
      const showTooltip = (row: HTMLButtonElement) => overflow.show(row, detail, '.history-row-title > strong, .history-author, .commit-ref > span', commit.hash);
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
        <svg className="history-graph" width={graph.width} height={56} aria-hidden="true">
          {graph.rows[index].paths.map((path, key) => <path d={path} key={key} />)}
          <circle cx={12 + graph.rows[index].column * 12} cy={28} r={commit.refs.length ? 5 : 3.5} className={commit.refs.length ? 'tip' : ''} />
        </svg>
        <span className="history-row-content"><span className="history-row-title"><strong>{commit.subject}</strong><CommitRefs commit={commit} /></span>
          <span className="history-row-meta"><span className="history-author">{commit.author}</span><time dateTime={commit.date}>{formattedDate.short}</time><span className={`commit-state ${status.kind}`}>{status.label}</span><code>{commit.shortHash}</code></span>
        </span>
      </button>;
    })}
    {!history.paged && snapshot.head && !commits.some(commit => commit.hash === snapshot.head) && <div className="history-range-note">本地 {snapshot.branch} 的指向不在最近 10 条记录中</div>}
    {!history.paged && snapshot.upstream && !commits.some(commit => commit.hash === snapshot.upstream?.hash) && <div className="history-range-note">{snapshot.upstream.name} 的指向不在最近 10 条记录中</div>}
    {history.error && <div className="history-range-note error-color" role="alert">{history.error}<button className="text-button" onClick={history.refresh}>刷新历史</button></div>}
    {!commits.length && !history.loading && !history.error && <div className="clean-state"><IconHistory size={28} stroke={1.3} /><strong>{history.paged ? '没有匹配提交' : '暂无提交'}</strong><span>{history.paged ? '试试其他关键词或分支' : '创建第一次提交后可查看记录'}</span></div>}
    </div>
    <div className={`history-pagination${history.paged ? '' : ' history-pagination--more'}`}>{history.paged ? <><button type="button" className="icon-button" aria-label="上一页提交" title="上一页" disabled={history.loading || history.offset === 0} onClick={history.previous}><IconChevronLeft size={16} /></button><span className="history-page-indicator">{history.loading ? '读取中…' : `第 ${Math.floor(history.offset / 25) + 1} 页`}</span><button type="button" className="icon-button" aria-label="下一页提交" title="下一页" disabled={history.loading || history.nextOffset === null} onClick={history.next}><IconChevronRight size={16} /></button><button type="button" className="icon-button" aria-label="刷新提交记录" title="刷新" disabled={history.loading} onClick={history.refresh}><IconRefresh size={15} className={history.loading ? 'spin' : undefined} /></button></> : commits.length >= 10 && <button type="button" className="history-more-link" onClick={history.expand}><span>更多历史</span><IconChevronsDown size={14} aria-hidden="true" /></button>}</div>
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
