import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;
const resources = new URL(import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/assets/pdf/', window.location.href);


export default function PdfPreview({ blob }: { blob: Blob }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState('');
  const [number, setNumber] = useState(1);
  const [scale, setScale] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    let task: ReturnType<typeof getDocument> | undefined;
    void blob.arrayBuffer().then(data => {
      if (!active) return;
      task = getDocument({
        data, useWasm: false, maxImageSize: 16777216, useSystemFonts: true,
        cMapUrl: new URL('cmaps/', resources).href, cMapPacked: true,
        standardFontDataUrl: new URL('standard_fonts/', resources).href,
      });
      return task.promise;
    }).then(doc => { if (active) setPdf(doc); }).catch(() => { if (active) setError('无法读取 PDF，请检查文件是否加密或损坏。'); });
    return () => { active = false; void task?.destroy(); };
  }, [blob]);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    void pdf.getPage(number).then(page => {
      const node = canvas.current;
      if (!active || !node) return;
      const base = page.getViewport({ scale: 1 });
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const fit = Math.max(100, node.parentElement!.clientWidth - 24) / base.width;
      const viewport = page.getViewport({ scale: Math.min(fit * scale * ratio, 4096 / Math.max(base.width, base.height)) });
      node.width = viewport.width;
      node.height = viewport.height;
      node.style.width = viewport.width / ratio + 'px';
      task = page.render({ canvas: node, viewport });
      return task.promise;
    }).catch(() => { if (active) setError('此页无法渲染。'); });
    return () => { active = false; task?.cancel(); };
  }, [pdf, number, scale]);
  if (!pdf) return <p role={error ? 'alert' : 'status'}>{error || '正在加载 PDF…'}</p>;
  return <>
    <div className="preview-bar">
      <button disabled={number <= 1} onClick={() => { setError(''); setNumber(number - 1); }}>上一页</button>
      <span>{number} / {pdf.numPages}</span>
      <button disabled={number >= pdf.numPages} onClick={() => { setError(''); setNumber(number + 1); }}>下一页</button>
      <button aria-label="缩小" disabled={scale <= 0.5} onClick={() => setScale(scale - 0.25)}>−</button>
      <button title="适应宽度" onClick={() => setScale(1)}>{Math.round(scale * 100)}%</button>
      <button aria-label="放大" disabled={scale >= 3} onClick={() => setScale(scale + 0.25)}>＋</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="preview-paper"><canvas ref={canvas} aria-label={'PDF 第 ' + number + ' 页'} /></div>
  </>;
}
