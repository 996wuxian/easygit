import { FilePreview } from '../preview/FilePreview';
import { IconCode, IconLoader2, IconPhoto } from '@tabler/icons-react';
import { imageSizeLabel } from '../files/imagePreview';
import type { MediaDiffState } from './useMediaDiff';
import './media-diff.css';

export interface MediaViewSwitch { preview: boolean; toggle: () => void }

export function MediaViewToolbar({ preview, toggle }: MediaViewSwitch) {
  const Icon = preview ? IconCode : IconPhoto;
  return <div className="media-diff-toolbar"><button type="button" className="text-button" onClick={toggle}>
    <Icon size={15} aria-hidden="true" />{preview ? '查看源码差异' : '返回媒体预览'}
  </button></div>;
}

export function MediaDiff({ media, single }: { media: MediaDiffState; single?: boolean }) {
  const { original, modified, originalPath, modifiedPath, originalLabel, modifiedLabel } = media;
  if (single) {
    if (modified.status === 'ready') return <FilePreview key={modified.url} file={modifiedPath} asset={modified} />;
    if (modified.status === 'loading') return <p className="files-message" role="status">正在读取文件…</p>;
    return <p className="files-message" role="alert">{modified.status === 'error' ? modified.error : '此版本没有可预览的文件。'}</p>;
  }
  const sides = [
    { side: 'original', version: original, label: modified.status === 'missing' ? '删除前' : '修改前', source: originalLabel, path: originalPath },
    { side: 'modified', version: modified, label: original.status === 'missing' ? '新增' : '修改后', source: modifiedLabel, path: modifiedPath },
  ].filter(side => side.version.status !== 'missing');
  return <div className="media-diff" role="region" aria-label="媒体差异" aria-busy={sides.some(side => side.version.status === 'loading')}>
    {!sides.length ? <p className="media-diff-empty">当前分区没有可预览的文件版本。</p> : sides.map(({ side, version, label, source, path }) =>
      <section className="media-version" key={side} aria-label={`${label} · ${source}`}>
        <header><strong>{label}</strong><span>{source}</span>
          {originalPath !== modifiedPath && <span className="media-version-path" title={path}>{path}</span>}
          {version.status === 'ready' && <small>{imageSizeLabel(version.size)}</small>}
        </header>
        <div className={`media-version-body${version.status === 'ready' && version.mime.startsWith('image/') ? ' media-version-image' : ''}`}>
          {version.status === 'ready' ? <FilePreview file={path} key={version.url} asset={version} label={`${label} · ${source} · ${path}`} />
            : version.status === 'loading' ? <p role="status"><IconLoader2 size={18} className="spin" />正在读取媒体…</p>
            : version.status === 'error' ? <p role="alert">{version.error}</p>
            : <p>此版本的文件格式无法预览。</p>}
        </div>
      </section>)}
  </div>;
}
