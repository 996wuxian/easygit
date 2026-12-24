import { Fragment, lazy, Suspense, useEffect, useState } from 'react';
import { IconArrowLeft, IconGitBranch, IconGitCompare, IconHistory, IconSearch, IconX } from '@tabler/icons-react';
import { git, type FileComparison, type FileHistoryEntry, type FileHistoryPage, type RepositorySnapshot } from '../../services/git';
import { MediaDiff, MediaViewToolbar } from '../diff/MediaDiff';
import { mediaPreviewMime, useVersionPreview } from '../diff/useMediaDiff';
import { SplitDiff } from '../diff/SplitDiff';
import '../diff/diff.css';
import './fileHistory.css';

const CodeEditor = lazy(() => import('./CodeEditor'));
const pageSize = 100;
const statuses: Record<string, string> = { A: '新增', D: '删除', M: '修改', R: '重命名', C: '复制', T: '类型变更' };
const short = (hash: string) => hash.slice(0, 8);
type Mode = 'change' | 'source' | 'working';
type Props = { snapshot: RepositorySnapshot; file: string; dirty?: boolean; onBack?: () => void };

export function FileHistory(props: Props) {
  const { snapshot, file } = props;
  return <HistoryBrowser key={JSON.stringify([snapshot.path, snapshot.head, file])} {...props} />;
}

function HistoryBrowser({ snapshot, file, dirty, onBack }: Props) {
  const [page, setPage] = useState<FileHistoryPage>();
  const [limit, setLimit] = useState(pageSize);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState('');
  const [pinned, setPinned] = useState('');
  const [mode, setMode] = useState<Mode>('change');
  const mediaFile = Boolean(mediaPreviewMime(file));
  const working = snapshot.files.some(item => item.path === file);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    git.fileHistory(snapshot.path, file, limit).then(data => {
      if (live) setPage(data);
    }, reason => {
      if (live) setError(String(reason));
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [snapshot.path, file, limit, retry]);

  const entries = page?.entries ?? [];
  const search = query.trim().toLowerCase();
  const filtered = entries.filter(item => [item.author, item.subject, item.hash, item.date.slice(0, 10), item.path]
    .some(value => value.toLowerCase().includes(search)));
  const current = filtered.find(item => item.hash === selection) ?? filtered[0];
  const base = entries.find(item => item.hash === pinned);
  const comparing = base && current && base !== current;
  function select(item: FileHistoryEntry, next: Mode = 'change') {
    setSelection(item.hash);
    setMode(next);
    if (next !== 'change') setPinned('');
  }
  function showWorking() {
    setQuery('');
    setPinned('');
    setSelection(entries[0]?.hash ?? '');
    setMode('working');
  }
  const workingOnly = !entries.length && working && !!page;
  const view = workingOnly ? 'working' : mode;
  const original = base ? base.after : view === 'change' ? current?.before : current?.after;
  const target = view === 'working' ? null : current?.after;
  const workingFile = view === 'working' ? file : null;
  const detailKey = JSON.stringify([original, target, workingFile, workingFile && snapshot.revision, view, current?.hash, pinned]);

  return <section className="file-history" aria-label="文件历史浏览器">
    <header className="fh-header">
      {onBack && <button className="text-button" onClick={onBack}><IconArrowLeft size={16} />返回编辑器</button>}
      <IconHistory size={19} /><strong title={file}>{file}</strong>
      {dirty && <small>草稿已保留 · 对比使用磁盘内容</small>}
      <span><IconGitBranch size={15} />{snapshot.branch || 'HEAD'}</span>
    </header>
    <div className="fh-layout">
      <aside className="fh-sidebar" aria-label="文件时间轴">
        <label className="fh-search"><IconSearch size={16} /><input type="search" aria-label="筛选文件历史" placeholder="搜索提交、作者、日期或哈希" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <div className="fh-list">
          {working && !search && <button className="fh-working" aria-pressed={view === 'working' && current === entries[0]} onClick={showWorking}>
            <span>工作区 · 未提交</span><small>查看磁盘改动</small>
          </button>}
          {filtered.map((item, index) => {
            const day = item.date.slice(0, 10);
            return <Fragment key={item.hash}>
              {day !== filtered[index - 1]?.date.slice(0, 10) && <h3>{day}</h3>}
              <button className="fh-entry" data-status={item.status} aria-current={current === item} title={item.subject + '\n' + item.date + ' · ' + item.path}
                onClick={() => select(item)} onDoubleClick={() => select(item, 'source')}>
                <span className="fh-meta"><time>{item.date.slice(11, 16)}</time><span>{item.author}</span><code>{short(item.hash)}</code></span>
                <strong>{item.subject || '无提交说明'}</strong>
                <span className="fh-stats"><span>{statuses[item.status] ?? item.status}</span>
                  {item.added !== null && item.removed !== null ? <><b>+{item.added}</b><em>−{item.removed}</em></> : '二进制'}
                  {base === item && <small>对比基准</small>}
                </span>
              </button>
            </Fragment>;
          })}
          {!loading && !error && !filtered.length && <p className="fh-message">{entries.length ? '已加载的记录中没有匹配项' : '当前分支暂无此文件的提交'}</p>}
          {loading && <p className="fh-message" role="status">正在读取文件历史…</p>}
          {error && <p className="fh-message" role="alert">{error}<button className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button></p>}
          {page?.more && !loading && !error && (limit < 5000
            ? <button className="text-button fh-more" onClick={() => setLimit(limit + pageSize)}>加载更早的提交</button>
            : <p className="fh-message">已显示最近 5000 条记录</p>)}
        </div>
        <footer>单击看变更 · 双击看{mediaFile ? '完整文件' : '完整源码'}</footer>
      </aside>
      <section className="fh-detail" aria-label="历史版本详情">
        {current && <div className="fh-toolbar">
          <div className="fh-modes">
            {([['change', '本次变更'], ['source', mediaFile ? '完整文件' : '完整源码'], ['working', '对比工作区']] as const).map(([value, label]) =>
              <button key={value} aria-pressed={!base && view === value} title={value === 'working' ? '与磁盘上的工作区文件对比' : label}
                onClick={() => { setPinned(''); select(current, value); }}>{label}</button>)}
          </div>
          <button className="text-button" disabled={!base && entries.length < 2} aria-pressed={!!base}
            onClick={() => { setPinned(base ? '' : current.hash); setMode('change'); }}>
            {base ? <IconX size={15} /> : <IconGitCompare size={16} />}{base ? '退出对比' : '选择两个版本对比'}
          </button>
        </div>}
        {base && <div className="fh-note">已固定左侧版本 {short(base.hash)} · {comparing ? '点击其他提交可更换右侧版本' : '在时间轴选择另一个版本'}</div>}
        {current && view === 'source' && <div className="fh-note">{current.path} · {short(current.hash)} · 只读</div>}
        {base && !comparing ? <p className="fh-message">请在时间轴选择要对比的提交</p>
          : current || workingOnly ? <VersionPreview key={detailKey} path={snapshot.path} base={original ?? null} target={target ?? null} workingFile={workingFile}
            source={view === 'source'} originalLabel={base ? short(base.hash) : view === 'change' ? '提交前' : current ? short(current.hash) : '尚未提交'}
            modifiedLabel={workingFile ? '工作区（磁盘）' : short(current.hash)}
            originalPath={base?.path ?? (view === 'change' && current?.oldPath || current?.path || file)}
            modifiedPath={workingFile ?? current.path} />
          : <p className="fh-message">{loading ? '正在读取…' : search ? '试试其他搜索词' : '暂无可预览的版本'}</p>}
      </section>
    </div>
  </section>;
}

function VersionPreview({ path, base, target, workingFile, source, ...labels }: {
  path: string; base: string | null; target: string | null; workingFile: string | null; source: boolean;
  originalLabel: string; modifiedLabel: string; originalPath: string; modifiedPath: string;
}) {
  const { media, preview, toggle } = useVersionPreview({ path, before: source ? null : base, after: target, workingFile }, labels);
  const [result, setResult] = useState<FileComparison>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (preview) return;
    let live = true;
    setError('');
    git.fileHistoryComparison(path, base, target, workingFile).then(data => {
      if (live) setResult(data);
    }, reason => {
      if (live) setError(String(reason));
    });
    return () => { live = false; };
  }, [path, base, target, workingFile, retry, preview]);
  const toolbar = toggle && <MediaViewToolbar {...toggle} />;
  if (media) return <>{toolbar}<MediaDiff media={media} single={source} /></>;
  if (error) return <>{toolbar}<p className="fh-message" role="alert">{error}<button className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button></p></>;
  if (!result) return <p className="fh-message" role="status">正在读取版本…</p>;
  if (result.binary) return <>{toolbar}<p className="fh-message">二进制或非 UTF-8 文件，无法展示文本内容。</p></>;
  if (source) return !result.modifiedExists ? <p className="fh-message">此版本已删除该文件。</p> :
    <>{toolbar}<Suspense fallback={<p className="fh-message">正在加载源码…</p>}>
      <CodeEditor repository={path} file={labels.modifiedPath} content={result.unchanged ?? ''} readOnly onChange={() => {}} onSave={() => {}} onFollow={() => {}} />
    </Suspense></>;
  return <>
    {toolbar}
    {result.unchanged !== null && result.originalExists === result.modifiedExists && <div className="fh-note">两个版本的文件内容相同</div>}
    <SplitDiff interactive startAtFirstChange comparison={result} {...labels} />
  </>;
}
