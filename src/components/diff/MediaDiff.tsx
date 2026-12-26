import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilePreview } from '../preview/FilePreview';
import {
  buildUnifiedDisplayEntries,
  diffMarkdownDocuments,
  MAX_MARKDOWN_BYTES,
  type MarkdownDiffResult,
} from '../preview/markdownDiff';
import {
  IconChevronDown,
  IconChevronUp,
  IconCode,
  IconFileText,
  IconLoader2,
  IconPhoto,
} from '@tabler/icons-react';
import { imageSizeLabel } from '../files/imagePreview';
import type { MediaDiffState } from './useMediaDiff';
import './media-diff.css';

export interface MediaViewSwitch {
  preview: boolean;
  toggle: () => void;
  kind?: 'markdown' | 'media';
}

export function MediaViewToolbar({ preview, toggle, kind }: MediaViewSwitch) {
  const isMarkdown = kind === 'markdown';
  const Icon = preview ? IconCode : isMarkdown ? IconFileText : IconPhoto;
  return <div className="media-diff-toolbar"><button type="button" className="text-button" onClick={toggle}>
    <Icon size={15} aria-hidden="true" />{preview ? '查看源码差异' : isMarkdown ? '返回文档预览' : '返回媒体预览'}
  </button></div>;
}

export function MediaDiff({ media, single }: { media: MediaDiffState; single?: boolean }) {
  const { original, modified, originalPath, modifiedPath, originalLabel, modifiedLabel } = media;
  const bothMarkdownReady = !single
    && original.status === 'ready' && original.mime === 'text/markdown' && original.blob.size <= MAX_MARKDOWN_BYTES
    && modified.status === 'ready' && modified.mime === 'text/markdown' && modified.blob.size <= MAX_MARKDOWN_BYTES;

  const originalBlob = original.status === 'ready' ? original.blob : undefined;
  const modifiedBlob = modified.status === 'ready' ? modified.blob : undefined;
  const [mdPair, setMdPair] = useState<{ origBlob: Blob; modBlob: Blob; original: string; modified: string } | null>(null);
  const [mdReadFailed, setMdReadFailed] = useState(false);
  const [mdLayout, setMdLayout] = useState<'unified' | 'split'>('unified');
  const [collapseContext, setCollapseContext] = useState(true);
  const [activeChangeIndex, setActiveChangeIndex] = useState(-1);

  useEffect(() => {
    setCollapseContext(true);
    setActiveChangeIndex(-1);
  }, [originalBlob, modifiedBlob]);

  useEffect(() => {
    if (!bothMarkdownReady || !originalBlob || !modifiedBlob) {
      setMdPair(null);
      setMdReadFailed(false);
      return;
    }
    let active = true;
    setMdReadFailed(false);
    void Promise.all([originalBlob.text(), modifiedBlob.text()]).then(([beforeText, afterText]) => {
      if (active) setMdPair({ origBlob: originalBlob, modBlob: modifiedBlob, original: beforeText, modified: afterText });
    }).catch(() => {
      if (active) { setMdPair(null); setMdReadFailed(true); }
    });
    return () => { active = false; };
  }, [bothMarkdownReady, originalBlob, modifiedBlob]);

  const activeMdPair = bothMarkdownReady && mdPair && mdPair.origBlob === originalBlob && mdPair.modBlob === modifiedBlob
    ? mdPair : null;

  const markdownDiff: MarkdownDiffResult | null = useMemo(
    () => (activeMdPair ? diffMarkdownDocuments(activeMdPair.original, activeMdPair.modified) : null),
    [activeMdPair],
  );

  const hasCollapsible = useMemo(() => {
    if (!markdownDiff) return false;
    return buildUnifiedDisplayEntries(markdownDiff.unified.items, true, new Set()).hasCollapsible;
  }, [markdownDiff]);

  const unifiedScrollRef = useRef<HTMLElement | null>(null);
  const originalScrollRef = useRef<HTMLElement | null>(null);
  const modifiedScrollRef = useRef<HTMLElement | null>(null);
  const syncingRef = useRef<'original' | 'modified' | null>(null);
  const syncFrameRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (syncFrameRef.current !== null) window.cancelAnimationFrame(syncFrameRef.current);
  }, []);

  const syncScroll = useCallback((source: 'original' | 'modified') => {
    if (syncingRef.current && syncingRef.current !== source) return;
    const from = source === 'original' ? originalScrollRef.current : modifiedScrollRef.current;
    const to = source === 'original' ? modifiedScrollRef.current : originalScrollRef.current;
    if (!from || !to) return;
    const fromRange = from.scrollHeight - from.clientHeight;
    const toRange = to.scrollHeight - to.clientHeight;
    if (fromRange <= 0 || toRange <= 0) return;

    syncingRef.current = source;
    const ratio = from.scrollTop / fromRange;
    to.scrollTop = Math.round(ratio * toRange);
    if (syncFrameRef.current !== null) window.cancelAnimationFrame(syncFrameRef.current);
    syncFrameRef.current = window.requestAnimationFrame(() => {
      syncingRef.current = null;
      syncFrameRef.current = null;
    });
  }, []);

  const jumpToChange = useCallback((delta: 1 | -1) => {
    const container = unifiedScrollRef.current;
    if (!container) return;
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-diff-change="true"]'));
    if (!nodes.length) return;
    const next = activeChangeIndex < 0
      ? (delta > 0 ? 0 : nodes.length - 1)
      : (activeChangeIndex + delta + nodes.length) % nodes.length;
    setActiveChangeIndex(next);
    nodes[next].scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [activeChangeIndex]);

  if (single) {
    if (modified.status === 'ready') {
      return <FilePreview
        key={modified.url}
        file={modifiedPath}
        asset={modified}
        markdownVariant={modified.mime === 'text/markdown' ? 'document' : undefined}
      />;
    }
    if (modified.status === 'loading') return <p className="files-message" role="status">正在读取文件…</p>;
    return <p className="files-message" role="alert">{modified.status === 'error' ? modified.error : '此版本没有可预览的文件。'}</p>;
  }

  const sides = [
    { side: 'original' as const, version: original, label: modified.status === 'missing' ? '删除前' : '修改前', source: originalLabel, path: originalPath },
    { side: 'modified' as const, version: modified, label: original.status === 'missing' ? '新增' : '修改后', source: modifiedLabel, path: modifiedPath },
  ].filter(side => side.version.status !== 'missing');

  const hasMarkdown = sides.some(item => item.version.status === 'ready' && item.version.mime === 'text/markdown');
  const diffStats = markdownDiff?.stats;
  const totalChanges = diffStats ? diffStats.added + diffStats.removed + diffStats.changed : 0;
  const noDiffChanges = Boolean(diffStats && totalChanges === 0);

  if (bothMarkdownReady && !markdownDiff && !mdReadFailed) {
    return <div className="media-diff media-diff--markdown media-diff--markdown-unified" role="region" aria-label="文档差异" aria-busy="true">
      <p className="media-diff-empty" role="status"><IconLoader2 size={18} className="spin" />正在分析文档变更…</p>
    </div>;
  }

  if (bothMarkdownReady && markdownDiff && mdLayout === 'unified' && modified.status === 'ready') {
    return <div
      className="media-diff media-diff--markdown media-diff--markdown-unified"
      role="region"
      aria-label="文档差异"
    >
      <section className="media-version media-version--markdown media-version--unified" aria-label={`文档统一差异 · ${originalLabel} → ${modifiedLabel}`}>
        <header className="media-md-bar">
          <div className="media-md-bar-info">
            <span className="media-md-range">{originalLabel} → {modifiedLabel}</span>
            {originalPath !== modifiedPath && <span className="media-version-path" title={`${originalPath} → ${modifiedPath}`}>{originalPath} → {modifiedPath}</span>}
            {diffStats && (
              <span className="media-md-stats">
                {noDiffChanges ? (
                  <span className="media-md-pill media-md-pill--same">内容一致</span>
                ) : (
                  <>
                    {diffStats.added > 0 && <span className="media-md-pill media-md-pill--added">+{diffStats.added} 新增</span>}
                    {diffStats.removed > 0 && <span className="media-md-pill media-md-pill--removed">−{diffStats.removed} 删除</span>}
                    {diffStats.changed > 0 && <span className="media-md-pill media-md-pill--changed">~{diffStats.changed} 修改</span>}
                  </>
                )}
              </span>
            )}
          </div>
          <div className="media-md-bar-actions">
            {hasCollapsible && (
              <button
                type="button"
                className="media-md-action"
                aria-pressed={!collapseContext}
                onClick={() => setCollapseContext(value => !value)}
              >
                {collapseContext ? '显示全文' : '仅看变更'}
              </button>
            )}
            {totalChanges > 0 && (
              <div className="media-md-nav" role="group" aria-label="跳转文档变更">
                <button type="button" className="media-md-nav-btn" aria-label="上一处变更" title="上一处变更" onClick={() => jumpToChange(-1)}>
                  <IconChevronUp size={14} aria-hidden="true" />
                </button>
                <button type="button" className="media-md-nav-btn" aria-label="下一处变更" title="下一处变更" onClick={() => jumpToChange(1)}>
                  <IconChevronDown size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            <div className="media-md-layout-switch" role="group" aria-label="文档对比方式">
              <button type="button" aria-pressed={true} onClick={() => setMdLayout('unified')}>统一</button>
              <button type="button" aria-pressed={false} onClick={() => setMdLayout('split')}>左右</button>
            </div>
          </div>
        </header>
        <div className="media-version-body media-version-markdown">
          <FilePreview
            file={modifiedPath}
            key={`unified:${original.url}:${modified.url}`}
            asset={modified}
            label={`文档统一差异 · ${modifiedPath}`}
            markdownVariant="unified"
            markdownUnifiedDiff={markdownDiff.unified}
            collapseContext={collapseContext}
            scrollRef={unifiedScrollRef}
          />
        </div>
      </section>
    </div>;
  }

  if (bothMarkdownReady && markdownDiff && mdLayout === 'split') {
    return <div className="media-diff media-diff--markdown media-diff--markdown-split" role="region" aria-label="文档左右对照">
      <div className="media-md-split-bar">
        <span className="media-md-split-hint">左右对照 · 同步滚动</span>
        <div className="media-md-layout-switch" role="group" aria-label="文档对比方式">
          <button type="button" aria-pressed={false} onClick={() => setMdLayout('unified')}>统一</button>
          <button type="button" aria-pressed={true} onClick={() => setMdLayout('split')}>左右</button>
        </div>
      </div>
      <div className="media-md-split-grid">
        {sides.map(({ side, version, label, source, path }) => {
          const diffSide = side === 'original' ? markdownDiff.original : markdownDiff.modified;
          return <section className="media-version media-version--markdown" key={side} aria-label={`${label} · ${source}`}>
            <header>
              <strong>{label}</strong>
              <span>{source}</span>
              {originalPath !== modifiedPath && <span className="media-version-path" title={path}>{path}</span>}
              {diffStats && (
                <span className="media-md-stats">
                  {noDiffChanges ? (
                    <span className="media-md-pill media-md-pill--same">内容一致</span>
                  ) : (
                    <>
                      {side === 'original' && diffStats.removed > 0 && <span className="media-md-pill media-md-pill--removed">−{diffStats.removed} 删除</span>}
                      {side === 'modified' && diffStats.added > 0 && <span className="media-md-pill media-md-pill--added">+{diffStats.added} 新增</span>}
                      {diffStats.changed > 0 && <span className="media-md-pill media-md-pill--changed">~{diffStats.changed} 修改</span>}
                    </>
                  )}
                </span>
              )}
              {version.status === 'ready' && <small>{imageSizeLabel(version.size)}</small>}
            </header>
            <div className="media-version-body media-version-markdown">
              {version.status === 'ready' && (
                <FilePreview
                  file={path}
                  key={version.url}
                  asset={version}
                  label={`${label} · ${source} · ${path}`}
                  markdownVariant="diff"
                  markdownDiffSide={diffSide}
                  scrollRef={side === 'original' ? originalScrollRef : modifiedScrollRef}
                  onScroll={() => syncScroll(side)}
                />
              )}
            </div>
          </section>;
        })}
      </div>
    </div>;
  }

  return <div
    className={`media-diff${hasMarkdown ? ' media-diff--markdown media-diff--single' : ''}`}
    role="region"
    aria-label="媒体差异"
    aria-busy={sides.some(side => side.version.status === 'loading')}
  >
    {!sides.length ? <p className="media-diff-empty">当前分区没有可预览的文件版本。</p> : sides.map(({ side, version, label, source, path }) => {
      const isMd = version.status === 'ready' && version.mime === 'text/markdown';
      return <section className={`media-version${isMd ? ' media-version--markdown' : ''}`} key={side} aria-label={`${label} · ${source}`}>
        <header>
          <strong>{label}</strong>
          <span>{source}</span>
          {originalPath !== modifiedPath && <span className="media-version-path" title={path}>{path}</span>}
          {version.status === 'ready' && <small>{imageSizeLabel(version.size)}</small>}
        </header>
        <div className={`media-version-body${version.status === 'ready' && version.mime.startsWith('image/') ? ' media-version-image' : ''}${isMd ? ' media-version-markdown' : ''}`}>
          {version.status === 'ready' ? (
            <FilePreview
              file={path}
              key={version.url}
              asset={version}
              label={`${label} · ${source} · ${path}`}
              markdownVariant={isMd ? 'document' : undefined}
            />
          ) : version.status === 'loading' ? <p role="status"><IconLoader2 size={18} className="spin" />正在读取媒体…</p>
            : version.status === 'error' ? <p role="alert">{version.error}</p>
            : <p>此版本的文件格式无法预览。</p>}
        </div>
      </section>;
    })}
  </div>;
}
