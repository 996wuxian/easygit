import { useEffect, useState } from 'react';
import { git, type GitFile, type RepositorySnapshot } from '../../services/git';
import { imagePreviewMime } from '../files/imagePreview';

const playbackMimes = new Map([
  ['mp4', 'video/mp4'], ['m4v', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime'], ['ogv', 'video/ogg'],
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['aac', 'audio/aac'], ['wav', 'audio/wav'],
  ['flac', 'audio/flac'], ['ogg', 'audio/ogg'], ['oga', 'audio/ogg'], ['opus', 'audio/ogg'],
]);

export function mediaPreviewMime(path: string): string | undefined {
  const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  return imagePreviewMime(path) ?? (extension ? playbackMimes.get(extension) : undefined);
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
  | { status: 'ready'; url: string; mime: string; size: number };

type Versions = ReturnType<typeof diffVersions>;
export type MediaDiffState = Versions & { original: MediaVersion; modified: MediaVersion };

function pendingMedia(mime: string | undefined): MediaVersion {
  return { status: mime ? 'loading' : 'unsupported' };
}

export function useMediaDiff(snapshot: RepositorySnapshot, staged: boolean, versions: Versions, enabled: boolean): MediaDiffState | undefined {
  const { originalPath, modifiedPath } = versions;
  const originalMime = mediaPreviewMime(originalPath);
  const modifiedMime = mediaPreviewMime(modifiedPath);
  const path = snapshot.path;
  const key = JSON.stringify([path, staged, originalPath, modifiedPath, snapshot.head, snapshot.revision]);
  const [result, setResult] = useState<{ key: string; original: MediaVersion; modified: MediaVersion } | null>(null);
  useEffect(() => {
    if (!enabled || !path) return;
    let active = true;
    const urls: string[] = [];
    setResult({ key, original: pendingMedia(originalMime), modified: pendingMedia(modifiedMime) });
    const load = async (side: 'original' | 'modified', mime: string) => {
      let media: MediaVersion;
      try {
        const bytes = await git.fileMedia(path, modifiedPath, staged, side === 'original');
        if (!active) return;
        if (!bytes.byteLength) media = { status: 'missing' };
        else {
          const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
          urls.push(url);
          media = { status: 'ready', mime, url, size: bytes.byteLength };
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
  }, [enabled, path, key, modifiedPath, staged, originalMime, modifiedMime]);
  if (!enabled) return undefined;
  const current = result?.key === key ? result : null;
  return {
    ...versions,
    original: current?.original ?? pendingMedia(originalMime),
    modified: current?.modified ?? pendingMedia(modifiedMime),
  };
}
