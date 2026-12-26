import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilePreview } from '../preview/FilePreview';
import { diffMarkdownDocuments, MAX_MARKDOWN_BYTES, type MarkdownDiffResult } from '../preview/markdownDiff';
import { IconCode, IconFileText, IconLoader2, IconPhoto } from '@tabler/icons-react';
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

  useEffect(() => {
    if (!bothMarkdownReady || !originalBlob || !modifiedBlob) {
      setMdPair(null);
      return;
    }
    let active = true;
    void Promise.all([originalBlob.text(), modifiedBlob.text()]).then(([beforeText, afterText]) => {
      if (active) setMdPair({ origBlob: originalBlob, modBlob: modifiedBlob, original: beforeText, modified: afterText });
    }).catch(() => {
      if (active) setMdPair(null);
    });
    return () => { active = false; };
  }, [bothMarkdownReady, originalBlob, modifiedBlob]);

  const activeMdPair = bothMarkdownReady && mdPair && mdPair.origBlob === originalBlob && mdPair.modBlob === modifiedBlob
    ? mdPair : null;

  const markdownDiff: MarkdownDiffResult | null = useMemo(
    () => (activeMdPair ? diffMarkdownDocuments(activeMdPair.original, activeMdPair.modified) : null),
    [activeMdPair],
  );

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
  const noDiffChanges = Boolean(diffStats && diffStats.added === 0 && diffStats.removed === 0 && diffStats.changed === 0);

  return <div
    className={`media-diff${hasMarkdown ? ' media-diff--markdown' : ''}${sides.length === 1 ? ' media-diff--single' : ''}`}
    role="region"
    aria-label="媒体差异"
    aria-busy={sides.some(side => side.version.status === 'loading')}
  >
    {!sides.length ? <p className="media-diff-empty">当前分区没有可预览的文件版本。</p> : sides.map(({ side, version, label, source, path }) => {
      const isMd = version.status === 'ready' && version.mime === 'text/markdown';
      const diffSide = isMd && markdownDiff ? (side === 'original' ? markdownDiff.original : markdownDiff.modified) : undefined;
      return <section className={`media-version${isMd ? ' media-version--markdown' : ''}`} key={side} aria-label={`${label} · ${source}`}>
        <header>
          <strong>{label}</strong>
          <span>{source}</span>
          {originalPath !== modifiedPath && <span className="media-version-path" title={path}>{path}</span>}
          {isMd && diffStats && (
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
        <div className={`media-version-body${version.status === 'ready' && version.mime.startsWith('image/') ? ' media-version-image' : ''}${isMd ? ' media-version-markdown' : ''}`}>
          {version.status === 'ready' ? (
            <FilePreview
              file={path}
              key={version.url}
              asset={version}
              label={`${label} · ${source} · ${path}`}
              markdownVariant={isMd ? (sides.length === 1 ? 'document' : 'diff') : undefined}
              markdownDiffSide={diffSide}
              scrollRef={isMd && sides.length === 2 ? (side === 'original' ? originalScrollRef : modifiedScrollRef) : undefined}
              onScroll={isMd && sides.length === 2 ? () => syncScroll(side) : undefined}
            />
          ) : version.status === 'loading' ? <p role="status"><IconLoader2 size={18} className="spin" />正在读取媒体…</p>
            : version.status === 'error' ? <p role="alert">{version.error}</p>
            : <p>此版本的文件格式无法预览。</p>}
        </div>
      </section>;
    })}
  </div>;
}
