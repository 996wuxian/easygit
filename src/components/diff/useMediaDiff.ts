import { useEffect, useState } from 'react';
import { git, type FileHistoryEntry, type GitFile, type RepositorySnapshot } from '../../services/git';
import { imagePreviewMime } from '../files/imagePreview';

const previewMimes = new Map<string, string>([
  ['md', 'text/markdown'], ['mdx', 'text/markdown'], ['markdown', 'text/markdown'], ['pdf', 'application/pdf'],
  ...['docx', 'xlsx', 'pptx', 'zip', 'rar', '7z', 'tar', 'gz'].map(ext => [ext, 'application/' + ext] as const),
  ...['doc', 'xls', 'ppt', 'psd', 'tif', 'tiff', 'heic', 'mkv', 'avi', 'wmv'].map(ext => [ext, 'application/octet-stream'] as const),
  ['mp4', 'video/mp4'], ['m4v', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime'], ['ogv', 'video/ogg'],
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['aac', 'audio/aac'], ['wav', 'audio/wav'],
  ['flac', 'audio/flac'], ['ogg', 'audio/ogg'], ['oga', 'audio/ogg'], ['opus', 'audio/ogg'],
]);

export function mediaPreviewMime(path: string): string | undefined {
  const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  return imagePreviewMime(path) ?? (extension ? previewMimes.get(extension) : undefined);
}

export function diffVersions(file: string, staged: boolean, entry?: GitFile) {
  return {
    originalPath: staged || entry?.worktreeStatus === 'R' ? entry?.oldPath ?? file : file,
    originalLabel: staged ? 'HEAD' : entry?.conflicted ? '当前分支' : '暂存区',
    modifiedPath: file,
    modifiedLabel: staged ? '暂存区' : '工作区',
  };
}

export type MediaVersion =
  | { status: 'loading' | 'missing' | 'unsupported' }
  | { status: 'error'; error: string }
  | { status: 'ready'; url: string; mime: string; size: number; blob: Blob };

type Versions = ReturnType<typeof diffVersions>;
export type MediaDiffState = Versions & { original: MediaVersion; modified: MediaVersion };

function pendingMedia(mime: string | undefined): MediaVersion {
  return { status: mime ? 'loading' : 'unsupported' };
}

export function useMediaDiff(snapshot: RepositorySnapshot, staged: boolean, versions: Versions, enabled: boolean): MediaDiffState | undefined {
  return useMediaVersions({ path: snapshot.path, staged, head: snapshot.head, revision: snapshot.revision }, versions, enabled);
}

type MediaSource = { path: string; commit: string; compareBase?: string } | { path: string; before: string | null; after: string | null; workingFile?: string | null; revision?: string } | (Pick<RepositorySnapshot, 'path' | 'head' | 'revision'> & { staged: boolean });

export function useMediaVersions(source: MediaSource, versions: Versions, enabled: boolean): MediaDiffState | undefined {
  const { originalPath, modifiedPath } = versions;
  const originalMime = mediaPreviewMime(originalPath);
  const modifiedMime = mediaPreviewMime(modifiedPath);
  const { path } = source;
  const commit = 'commit' in source ? source.commit : undefined;
  const compareBase = 'compareBase' in source ? source.compareBase : undefined;
  const before = 'before' in source ? source.before : undefined;
  const after = 'after' in source ? source.after : undefined;
  const workingFile = 'workingFile' in source ? source.workingFile : undefined;
  const staged = 'staged' in source && source.staged;
  const key = JSON.stringify([source, originalPath, modifiedPath]);
  const [result, setResult] = useState<{ key: string; original: MediaVersion; modified: MediaVersion } | null>(null);
  useEffect(() => {
    if (!enabled || !path) { setResult(null); return; }
    let active = true;
    const urls: string[] = [];
    setResult({ key, original: pendingMedia(originalMime), modified: pendingMedia(modifiedMime) });
    const load = async (side: 'original' | 'modified', mime: string) => {
      let media: MediaVersion;
      try {
        const original = side === 'original';
        const oid = original ? before : after;
        let bytes: ArrayBuffer;
        if (!original && workingFile) bytes = await git.fileMedia(path, workingFile, false, false);
        else if (oid !== undefined) bytes = oid ? await git.historyMedia(path, oid) : new ArrayBuffer(0);
        else if (commit !== undefined) bytes = compareBase
          ? await git.commitMedia(path, commit, modifiedPath, original, compareBase)
          : await git.commitMedia(path, commit, modifiedPath, original);
        else bytes = await git.fileMedia(path, modifiedPath, staged, original);
        if (!active) return;
        if (!bytes.byteLength) media = { status: 'missing' };
        else {
          const blob = new Blob([bytes], { type: mime });
          const url = URL.createObjectURL(blob);
          urls.push(url);
          media = { status: 'ready', mime, url, blob, size: bytes.byteLength };
        }
      } catch (error) {
        if (!active) return;
        media = { status: 'error', error: String(error) };
      }
      setResult(current => current?.key === key ? { ...current, [side]: media } : current);
    };
    if (originalMime) void load('original', originalMime);
    if (modifiedMime) void load('modified', modifiedMime);
    return () => { active = false; urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [enabled, path, key, modifiedPath, staged, commit, compareBase, before, after, workingFile, originalMime, modifiedMime]);
  if (!enabled) return undefined;
  const current = result?.key === key ? result : null;
  return {
    ...versions,
    original: current?.original ?? pendingMedia(originalMime),
    modified: current?.modified ?? pendingMedia(modifiedMime),
  };
}

export function hasPreviewSource(mime?: string) {
  return mime === 'image/svg+xml' || mime === 'text/markdown';
}

export function useVersionPreview(source: MediaSource, versions: Versions, enabled = true) {
  const [sourceKey, setSourceKey] = useState('');
  const key = JSON.stringify([source, versions]);
  const mime = mediaPreviewMime(versions.modifiedPath);
  const available = enabled && Boolean(mime || mediaPreviewMime(versions.originalPath));
  const preview = available && key !== sourceKey;
  const media = useMediaVersions(source, versions, preview);
  const toggle = available && hasPreviewSource(mime)
    ? { preview, toggle: () => setSourceKey(preview ? key : ''), kind: (mime === 'text/markdown' ? 'markdown' : 'media') as 'markdown' | 'media' } : undefined;
  return { media, toggle, preview };
}

export function useHistoryPreview(path: string, entry: FileHistoryEntry | null, enabled = true) {
  return useVersionPreview({ path, before: entry?.before ?? null, after: entry?.after ?? null }, {
    originalPath: entry?.oldPath ?? entry?.path ?? '', modifiedPath: entry?.path ?? '',
    originalLabel: '提交前', modifiedLabel: '本次提交',
  }, !!entry && enabled);
}
