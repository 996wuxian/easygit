import { Component, type ReactNode, type RefObject, type UIEventHandler, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { imageSizeLabel } from '../files/imagePreview';
import type { MarkdownDiffSide, MarkdownUnifiedDiff } from './markdownDiff';
import './preview.css';

const Pdf = lazy(() => import('./PdfPreview'));
const Document = lazy(() => import('./DocumentPreview'));
const Markdown = lazy(() => import('./MarkdownPreview'));

class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <p role="alert">此文件无法在当前窗口预览。</p> : this.props.children;
  }
}

export interface PreviewAsset { mime: string; url: string; blob?: Blob; text?: string }

function OpenCopy({ blob, file }: { blob: Blob; file: string }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function open() {
    if (!window.confirm('使用系统默认应用打开临时副本？请仅打开来源可信的文件。对副本的修改不会写回项目。')) return;
    setPending(true);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_preview_copy', await blob.arrayBuffer(), { headers: { 'x-preview-extension': file.split('.').pop()!.toLowerCase() } });
    } catch (reason) { setError(String(reason)); }
    finally { setPending(false); }
  }
  return <div className="preview-bar"><span>{imageSizeLabel(blob.size)}</span>
    <button type="button" className="text-button" disabled={pending} onClick={open}>用系统应用打开副本</button>
    {error && <span role="alert">{error}</span>}</div>;
}

function ImageView({ url, label, fail }: { url: string; label: string; fail: () => void }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  useEffect(() => {
    const area = viewport.current!;
    function wheel(e: WheelEvent) {
      const img = area.querySelector('img');
      if (!img?.naturalWidth || (!e.ctrlKey && !e.metaKey && area.closest('.media-diff') && zoom === null)) return;
      e.preventDefault();
      const ratio = img.width / img.naturalWidth;
      setZoom(Math.min(10, Math.max(0.02, ratio * (e.deltaY < 0 ? 1.2 : 1 / 1.2))));
    }
    area.addEventListener('wheel', wheel, { passive: false });
    return () => area.removeEventListener('wheel', wheel);
  }, [zoom]);
  return <div className="preview-image">
    <div className="preview-bar">
      <button className="text-button" aria-pressed={zoom === null} onClick={() => setZoom(null)}>适应窗口</button>
      <button className="text-button" aria-pressed={zoom === 1} onClick={() => setZoom(1)}>原始尺寸</button>
      {size.width > 0 && <span>{size.width} × {size.height} px {zoom && Math.round(zoom * 100) + '%'}</span>}
    </div>
    <div ref={viewport} className={'file-image-viewport' + (zoom ? ' actual-size' : '')} title="Ctrl + 滚轮缩放，按住拖动"
      onPointerDown={e => {
        if (!zoom || e.button !== 0) return;
        const area = e.currentTarget;
        area.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, left: area.scrollLeft, top: area.scrollTop };
      }} onLostPointerCapture={() => { drag.current = null; }} onPointerMove={e => {
        if (!drag.current) return;
        e.currentTarget.scrollLeft = drag.current.left + drag.current.x - e.clientX;
        e.currentTarget.scrollTop = drag.current.top + drag.current.y - e.clientY;
      }}>
      <img src={url} alt={label} draggable={false} onError={fail} style={zoom && size.width ? { width: size.width * zoom } : undefined}
        onLoad={e => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} />
    </div>
  </div>;
}

export function FilePreview({
  asset,
  file,
  label = file,
  markdownVariant,
  markdownDiffSide,
  markdownUnifiedDiff,
  collapseContext,
  scrollRef,
  onScroll,
}: {
  asset: PreviewAsset;
  file: string;
  label?: string;
  markdownVariant?: 'document' | 'diff' | 'split' | 'unified';
  markdownDiffSide?: MarkdownDiffSide;
  markdownUnifiedDiff?: MarkdownUnifiedDiff;
  collapseContext?: boolean;
  scrollRef?: RefObject<HTMLElement | null>;
  onScroll?: UIEventHandler<HTMLElement>;
}) {
  const { mime, url, blob } = asset;
  const [failed, setFailed] = useState(false);
  const fail = () => setFailed(true);
  const external = blob && mime !== 'text/markdown' && mime !== 'image/svg+xml';
  return <div className="shared-preview" aria-label={label}>
    <PreviewBoundary><Suspense fallback={<p role="status">正在加载预览…</p>}>
      {failed || mime === 'application/octet-stream' ? <p role="status">无法内嵌预览此格式或编码。{file}</p>
        : mime.startsWith('video/') ? <video src={url} aria-label={label} controls preload="metadata" onError={fail} />
        : mime.startsWith('audio/') ? <audio src={url} aria-label={label} controls preload="metadata" onError={fail} />
        : mime.startsWith('image/') ? <ImageView url={url} label={label} fail={fail} />
        : mime === 'text/markdown' ? <Markdown text={asset.text} blob={blob} variant={markdownVariant} diffSide={markdownDiffSide} unifiedDiff={markdownUnifiedDiff} collapseContext={collapseContext} scrollRef={scrollRef} onScroll={onScroll} />
        : blob && (mime === 'application/pdf' ? <Pdf blob={blob} /> : <Document blob={blob} file={file} />)}
    </Suspense></PreviewBoundary>
    {external && (failed || !mime.startsWith('image/')) && <OpenCopy blob={blob} file={file} />}
  </div>;
}
