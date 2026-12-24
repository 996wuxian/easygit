// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRepository, git, type GitFile } from '../../services/git';
import { FileContent } from '../files/FileContent';
import { FileHistory } from '../files/FileHistory';
import { CommitCompareDialog } from '../commits/CommitCompareDialog';
import { DiffPanel } from './DiffPanel';

const bytes = new Uint8Array([1, 2, 3]).buffer;
const entry = (path: string, change: Partial<GitFile> = {}): GitFile => ({
  path, oldPath: null, indexStatus: 'M', worktreeStatus: 'M', staged: true,
  unstaged: true, untracked: false, conflicted: false, ...change,
});
const actions = { busy: false, onStage: vi.fn(), onUnstage: vi.fn(), onDiscard: vi.fn(), onResolveConflict: vi.fn(), onDiscardBlock: vi.fn() };
const notify = vi.fn();
let host: HTMLDivElement;
let root: Root;
let sequence: number;
const render = async (file: GitFile, staged = false) => {
  const snapshot = { ...emptyRepository(), path: 'X:/QA/project', head: 'one', files: [file] };
  await act(async () => root.render(<DiffPanel {...actions} snapshot={snapshot} selected={file.path} staged={staged} onStagedChange={vi.fn()} notify={notify} />));
};
const click = async (label: string) => {
  const button = [...document.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === label || node.textContent === label);
  if (!button) throw new Error(`找不到按钮 ${label}`);
  await act(async () => button.click());
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sequence = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:media-${++sequence}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(git, 'fileMedia').mockResolvedValue(bytes);
  vi.spyOn(git, 'diff').mockResolvedValue('@@ -1 +1 @@\n-旧 SVG\n+新 SVG\n');
  vi.spyOn(git, 'blame').mockResolvedValue({ original: null, modified: null });
  vi.spyOn(git, 'comparison').mockResolvedValue({ diff: '', binary: false, originalExists: true, modifiedExists: true, unchanged: '' });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('媒体差异预览', () => {
  it('项目文件只加载工作区视频，隐藏标签页时释放播放地址', async () => {
    const doc = { repository: 'repo', file: 'demo.MP4', key: 1, draft: '',
      original: { content: null, lineEnding: 'lf' as const, bom: false, revision: 'r1', reason: null } };
    const view = (active: boolean) => <FileContent active={active} doc={doc} readOnly onChange={vi.fn()} onSave={vi.fn()} onFollow={vi.fn()} />;
    await act(async () => root.render(view(true)));
    expect(git.fileMedia).toHaveBeenCalledExactlyOnceWith('repo', 'demo.MP4', false, false);
    expect(host.querySelector('video')?.controls).toBe(true);
    await act(async () => root.render(view(false)));
    expect(host.querySelector('video')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:media-1');
  });

  it('历史记录读取两个历史对象，完整文件只展示所选版本', async () => {
    const snapshot = { ...emptyRepository(), path: 'repo', head: 'head' };
    const file = 'voice.mp3';
    vi.spyOn(git, 'fileHistory').mockResolvedValue({ more: false, entries: [{
      hash: 'abc', author: 'QA', subject: 'edit', date: '2026-01-01', path: file, oldPath: null,
      status: 'M', before: 'previous', after: 'current', added: null, removed: null,
    }] });
    const read = vi.spyOn(git, 'historyMedia').mockResolvedValue(bytes);
    await act(async () => root.render(<FileHistory snapshot={snapshot} file={file} />));
    expect(read.mock.calls).toEqual([['repo', 'previous'], ['repo', 'current']]);
    expect(host.querySelectorAll('audio')).toHaveLength(2);
    await click('完整文件');
    expect(host.querySelectorAll('audio')).toHaveLength(1);
    expect(git.fileMedia).not.toHaveBeenCalled();
  });

  it('跨提交比较读取明确的基准版本，避免回退到第一父提交', async () => {
    const base = { hash: 'abc', shortHash: 'a', author: 'QA', subject: 'base', date: '2026-01-01', refs: [], parents: [], local: true, remote: true };
    vi.spyOn(git, 'compareCommits').mockResolvedValue({ base: 'abc', target: 'def', files: [{ path: 'test.webp', oldPath: null, status: 'M' }] });
    const read = vi.spyOn(git, 'commitMedia').mockResolvedValue(bytes);
    await act(async () => root.render(<CommitCompareDialog path="repo" base={base} target={{ ...base, hash: 'def' }} onClose={vi.fn()} />));
    expect(read).toHaveBeenCalledWith('repo', 'def', 'test.webp', true, 'abc');
    expect(host.querySelectorAll('img')).toHaveLength(2);
  });

  it('新增图片和删除的 GIF 只显示存在的版本，并释放切换前的预览地址', async () => {
    const load = vi.mocked(git.fileMedia);
    load.mockImplementation(async (_path, file, _staged, original) =>
      original === (file === 'added.png') ? new ArrayBuffer(0) : bytes);
    await render(entry('added.png', { untracked: true }));
    expect(host.querySelectorAll('.media-diff img')).toHaveLength(1);
    expect(host.querySelector('img')?.alt).toBe('新增 · 工作区 · added.png');
    expect(git.diff).not.toHaveBeenCalled();
    await render(entry('deleted.gif', { worktreeStatus: 'D' }));
    expect(host.querySelector('img')?.alt).toBe('删除前 · 暂存区 · deleted.gif');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:media-1');
  });

  it('SVG 默认显示两份预览，在全屏复用预览并可切换到源码', async () => {
    await render(entry('icon.svg', { oldPath: 'previous.svg', indexStatus: 'R' }), true);
    expect([...host.querySelectorAll('img')].map(node => node.alt)).toEqual([
      '修改前 · HEAD · previous.svg', '修改后 · 暂存区 · icon.svg',
    ]);
    expect(git.fileMedia).toHaveBeenCalledWith('X:/QA/project', 'icon.svg', true, true);
    await click('展开媒体预览');
    const dialog = document.querySelector('[aria-label="代码差异 · 全屏"]')!;
    expect(dialog.querySelectorAll('.media-diff img')).toHaveLength(2);
    expect(git.fileMedia).toHaveBeenCalledTimes(2);
    expect(git.comparison).not.toHaveBeenCalled();
    await click('查看源码差异');
    expect(git.diff).toHaveBeenCalledWith('X:/QA/project', 'icon.svg', true);
    expect(git.comparison).toHaveBeenCalledWith('X:/QA/project', 'icon.svg', true);
    expect(dialog.querySelector('.media-diff')).toBeNull();
  });

  it('显示视频和音频播放控件，单侧读取失败仍显示另一侧', async () => {
    vi.mocked(git.fileMedia).mockRejectedValueOnce('此版本超过 64 MiB');
    await render(entry('clip.webm'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('64 MiB');
    const video = host.querySelector('video')!;
    expect(video.controls).toBe(true);
    expect(video.autoplay).toBe(false);
    await render(entry('sound.wav'), true);
    expect(host.querySelectorAll('audio')).toHaveLength(2);
    expect(host.querySelector('audio')?.controls).toBe(true);
    expect(host.querySelector('video')).toBeNull();
  });
});
