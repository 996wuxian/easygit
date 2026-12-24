import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { EditorDocument } from './useFileEditor';
import type { FileReference } from './referencePaths';
import { FilePreview } from '../preview/FilePreview';
import { mediaPreviewMime, useMediaVersions } from '../diff/useMediaDiff';
import { MediaDiff } from '../diff/MediaDiff';
import { svgPreviewUrl } from './imagePreview';

const CodeEditor = lazy(() => import('./CodeEditor'));

export function FileContent({ active = true, doc, blameHead, readOnly, onChange, onSave, onFollow, notify }: {
  active?: boolean; blameHead?: string | null;
  doc: EditorDocument; readOnly: boolean; onChange: (content: string) => void; onSave: () => void;
  onFollow: (reference: FileReference) => void; notify?: (message: string, error?: boolean) => void;
}) {
  const image = doc.original.image;
  const svgSourceAvailable = image?.mime === 'image/svg+xml' && doc.original.content !== null;
  const editableSvg = svgSourceAvailable && !doc.original.readOnly;
  const [source, setSource] = useState(Boolean(doc.target));
  const mime = mediaPreviewMime(doc.file);
  const markdown = mime === 'text/markdown' && doc.original.content !== null;
  const binary = !image && !markdown && !!mime;
  const media = useMediaVersions({ path: doc.repository, before: null, after: null, workingFile: doc.file, revision: doc.original.revision }, {
    originalPath: doc.file, modifiedPath: doc.file, originalLabel: '', modifiedLabel: '工作区',
  }, active && binary);
  const url = useMemo(() => editableSvg ? svgPreviewUrl(doc.draft) : image?.dataUrl, [editableSvg, doc.draft, image?.dataUrl]);
  useEffect(() => { if (doc.target) setSource(true); }, [doc.target]);
  const switchable = markdown || svgSourceAvailable;
  const preview = !source || !switchable;
  if (binary) return <div className="file-content">{media && <MediaDiff media={media} single />}</div>;
  return <div className="file-content">
    {switchable && <div className="file-content-toolbar">
      <div className="file-view-mode" role="group" aria-label={markdown ? 'Markdown 查看方式' : 'SVG 查看方式'}>
        <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>预览</button>
        <button type="button" aria-pressed={source} onClick={() => setSource(true)}>源码</button>
      </div>
    </div>}
    {preview && markdown ? <FilePreview file={doc.file} asset={{ mime: 'text/markdown', text: doc.draft, url: '' }} />
      : preview && image && url ? <FilePreview key={url} file={doc.file} asset={{ url, mime: image.mime }} />
      : doc.original.content !== null ?
      <Suspense fallback={<div className="files-message" role="status">正在加载编辑器…</div>}>
        <CodeEditor repository={doc.repository} file={doc.file} content={doc.draft} target={doc.target} readOnly={readOnly} onChange={onChange} onSave={onSave} onFollow={onFollow} notify={notify}
          original={doc.original} blameHead={blameHead} external={doc.external} />
      </Suspense> : <div className="files-message">{doc.original.reason ?? '此文件暂不支持预览。'}</div>}
  </div>;
}
