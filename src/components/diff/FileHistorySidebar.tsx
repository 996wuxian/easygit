import { useEffect, useMemo, useState } from 'react';
import { IconHistory, IconLoader2, IconSearch, IconX } from '@tabler/icons-react';
import { git, type FileHistoryEntry, type FileHistoryPage } from '../../services/git';

const fullDateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false });
const pageSize = 100;
const statuses: Record<string, { label: string; kind: string }> = {
  A: { label: '新增', kind: 'added' },
  D: { label: '删除', kind: 'deleted' },
  M: { label: '修改', kind: 'modified' },
  R: { label: '重命名', kind: 'renamed' },
  C: { label: '复制', kind: 'renamed' },
  T: { label: '类型变更', kind: 'modified' },
};

export const shortCommitHash = (hash: string) => hash.slice(0, 8);

export function formatHistoryDate(value: string): { full: string; day: string; time: string } {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { full: value, day: value.slice(0, 10) || '未知日期', time: value.slice(11, 16) };
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return { full: fullDateFormat.format(date), day, time };
}

function statusBadge(status: string): { label: string; kind: string } {
  return statuses[status.slice(0, 1)] ?? { label: status || '修改', kind: 'modified' };
}

interface HistoryState {
  key: string;
  page: FileHistoryPage | null;
  loading: boolean;
  error: string;
}

interface FileHistorySidebarProps {
  repository: string;
  head: string | null;
  file: string;
  staged: boolean;
  currentStats?: { added: number; removed: number };
  selectedCommit: FileHistoryEntry | null;
  onSelectCommit: (entry: FileHistoryEntry | null) => void;
  onInspectFullSource?: (entry: FileHistoryEntry | null) => void;
  onClose: () => void;
}

export function FileHistorySidebar(props: FileHistorySidebarProps) {
  return <FileHistorySidebarBody key={JSON.stringify([props.repository, props.head, props.file])} {...props} />;
}

function FileHistorySidebarBody({ repository, head, file, staged, currentStats, selectedCommit, onSelectCommit, onInspectFullSource, onClose }: FileHistorySidebarProps) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<HistoryState | null>(null);
  const requestKey = JSON.stringify([repository, head, file, limit, retry]);

  useEffect(() => {
    if (!repository || !file) return;
    let active = true;
    setState(current => ({
      key: requestKey,
      page: current?.page ?? null,
      loading: true,
      error: '',
    }));
    void git.fileHistory(repository, file, limit).then(page => {
      if (active) setState({ key: requestKey, page, loading: false, error: '' });
    }, reason => {
      if (active) setState(current => ({
        key: requestKey,
        page: current?.key === requestKey ? current.page : null,
        loading: false,
        error: String(reason),
      }));
    });
    return () => { active = false; };
  }, [repository, file, limit, retry, requestKey]);

  const current = state?.key === requestKey ? state : null;
  const page = current?.page ?? null;
  const entries = page?.entries ?? [];
  const loading = current?.loading ?? Boolean(repository && file);
  const error = current?.error ?? '';
  const needle = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!needle) return entries;
    return entries.filter(item => [item.author, item.subject, item.hash, item.date.slice(0, 10), item.path, item.oldPath ?? '']
      .some(value => value.toLowerCase().includes(needle)));
  }, [entries, needle]);

  const groups = useMemo(() => {
    const result: { day: string; entries: FileHistoryEntry[] }[] = [];
    for (const entry of filtered) {
      const { day } = formatHistoryDate(entry.date);
      const last = result.at(-1);
      if (last && last.day === day) last.entries.push(entry);
      else result.push({ day, entries: [entry] });
    }
    return result;
  }, [filtered]);

  const currentActive = selectedCommit === null;

  return <aside className="diff-history-sidebar" aria-label="文件历史">
    <div className="diff-history-header">
      <div className="diff-history-heading">
        <IconHistory size={15} aria-hidden="true" />
        <strong>文件历史</strong>
        {page && !loading && <span className="diff-history-count">{filtered.length}{page.more ? '+' : ''}</span>}
      </div>
      <button type="button" className="icon-button" aria-label="关闭文件历史" title="收起文件历史" onClick={onClose}><IconX size={15} /></button>
    </div>
    <div className="diff-history-search-wrap">
      <div className="diff-history-search">
        <IconSearch size={15} aria-hidden="true" />
        <input
          type="text"
          aria-label="搜索文件提交历史"
          placeholder="搜索提交、作者、日期或哈希"
          value={search}
          onChange={event => setSearch(event.target.value)}
          maxLength={120}
        />
        {search && <button type="button" className="icon-button" aria-label="清空历史搜索" onClick={() => setSearch('')}><IconX size={13} /></button>}
      </div>
    </div>
    <div className="diff-history-list" role="region" aria-label="文件历史提交列表" aria-busy={loading}>
      <div className="diff-history-group diff-history-group--current">
        <div className="diff-history-group-items">
          <div className={`diff-history-row diff-history-row--current ${currentActive ? 'active' : ''}`}>
            <span className="diff-history-rail" aria-hidden="true"><span className="diff-history-dot" /></span>
            <button
              type="button"
              className={`diff-history-card ${currentActive ? 'active' : ''}`}
              aria-current={currentActive ? 'true' : undefined}
              onClick={() => onSelectCommit(null)}
              onDoubleClick={() => onInspectFullSource?.(null)}
            >
              <span className="diff-history-card-top">
                <span className="diff-history-current-tag">{staged ? '暂存区' : '工作区'}</span>
                <span className="diff-history-author">当前未提交</span>
              </span>
              <strong className="diff-history-subject">当前更改</strong>
              {currentStats && <span className="diff-history-card-bottom">
                <span className="diff-history-status modified">实时</span>
                <span className="diff-history-stat-add">+{currentStats.added}</span>
                <span className="diff-history-stat-remove">-{currentStats.removed}</span>
              </span>}
            </button>
          </div>
        </div>
      </div>

      {groups.map(group => <div className="diff-history-group" key={group.day}>
        <div className="diff-history-date">{group.day}</div>
        <div className="diff-history-group-items">
          {group.entries.map(entry => {
            const active = selectedCommit?.hash === entry.hash;
            const badge = statusBadge(entry.status);
            const formatted = formatHistoryDate(entry.date);
            const pathNote = entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path !== file ? entry.path : null;
            return <div className={`diff-history-row ${active ? 'active' : ''}`} data-status={entry.status.slice(0, 1)} key={entry.hash}>
              <span className="diff-history-rail" aria-hidden="true"><span className="diff-history-dot" /></span>
              <button
                type="button"
                className={`diff-history-card ${active ? 'active' : ''}`}
                aria-current={active ? 'true' : undefined}
                title={`${entry.subject}\n${entry.author} · ${formatted.full}\n${entry.hash}`}
                onClick={() => onSelectCommit(entry)}
                onDoubleClick={() => onInspectFullSource?.(entry)}
              >
                <span className="diff-history-card-top">
                  {formatted.time && <time dateTime={entry.date}>{formatted.time}</time>}
                  <span className="diff-history-author">{entry.author}</span>
                  <code>{shortCommitHash(entry.hash)}</code>
                </span>
                <strong className="diff-history-subject">{entry.subject || '无提交说明'}</strong>
                <span className="diff-history-card-bottom">
                  <span className={`diff-history-status ${badge.kind}`}>{badge.label}</span>
                  {entry.added !== null && entry.removed !== null ? <>
                    <span className="diff-history-stat-add">+{entry.added}</span>
                    <span className="diff-history-stat-remove">-{entry.removed}</span>
                  </> : <span className="diff-history-binary">二进制</span>}
                </span>
                {pathNote && <span className="diff-history-card-path" title={pathNote}>{pathNote}</span>}
              </button>
            </div>;
          })}
        </div>
      </div>)}

      {error && <div className="diff-history-state error-color" role="alert">
        <span>{error}</span>
        <button type="button" className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button>
      </div>}

      {loading && <div className="diff-history-state" role="status"><IconLoader2 size={15} className="spin" aria-hidden="true" /><span>正在读取文件历史…</span></div>}

      {!loading && !error && filtered.length === 0 && <div className="diff-history-empty">
        <strong>{needle ? '没有匹配的提交' : '暂无历史提交'}</strong>
        <span>{needle ? '试试其他关键词' : '该文件尚未有已提交的历史记录'}</span>
      </div>}

      {!loading && !error && page?.more && (limit < 5000
        ? <div className="diff-history-more"><button type="button" className="text-button" onClick={() => setLimit(currentLimit => currentLimit + pageSize)}>加载更早的提交</button></div>
        : <div className="diff-history-end">已显示最近 5000 条记录</div>)}

      {!loading && !error && page && !page.more && filtered.length > 0 && <div className="diff-history-end">已显示全部历史提交</div>}
    </div>
    <div className="diff-history-footer">单击看变更 · 双击看完整源码</div>
  </aside>;
}
