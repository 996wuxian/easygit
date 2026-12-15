// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import {
  emptyRepository,
  git,
  type FileComparison,
  type FileHistoryEntry,
  type FileHistoryPage,
  type GitFile,
  type RepositorySnapshot,
} from './services/git';

vi.mock('./components/WindowControls', () => ({ WindowControls: () => null }));

const workspace = { name: 'Alpha', path: 'X:/Projects/Alpha' };
const files: GitFile[] = [
  { path: 'src/app.ts', oldPath: null, indexStatus: ' ', worktreeStatus: 'M', staged: false, unstaged: true, untracked: false, conflicted: false },
  { path: 'src/utils.ts', oldPath: null, indexStatus: ' ', worktreeStatus: 'M', staged: false, unstaged: true, untracked: false, conflicted: false },
];
const currentDiff = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-current old\n+current new\n';
const historyEntries: FileHistoryEntry[] = [
  {
    hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    author: '林岚',
    date: '2026-11-10T10:20:30+08:00',
    subject: 'refactor: 重命名并优化入口',
    path: 'src/app.ts',
    oldPath: 'src/legacy.ts',
    status: 'R',
    before: '1111111111111111111111111111111111111111',
    after: '2222222222222222222222222222222222222222',
    added: 12,
    removed: 9,
  },
  {
    hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    author: '陈晨',
    date: '2026-10-01T09:00:00+08:00',
    subject: 'feat: 初始化入口文件',
    path: 'src/legacy.ts',
    oldPath: null,
    status: 'A',
    before: null,
    after: '1111111111111111111111111111111111111111',
    added: 24,
    removed: 0,
  },
];
const historyComparison: FileComparison = {
  diff: '@@ -1 +1,2 @@\n-legacy line\n+renamed line 1\n+renamed line 2\n',
  unchanged: null,
  binary: false,
  originalExists: true,
  modifiedExists: true,
};
const historyPatch = 'diff --git a/src/legacy.ts b/src/app.ts\n--- a/src/legacy.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n-legacy line\n+renamed line 1\n+renamed line 2\n';

let host: HTMLDivElement;
let root: Root;
const ready = () => {};

function snapshot(): RepositorySnapshot {
  return { ...emptyRepository(), ...workspace, branch: 'main', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', files: structuredClone(files) };
}

function button(label: string, scope: ParentNode = document.body) {
  const match = Array.from(scope.querySelectorAll('button')).find(node =>
    node.getAttribute('aria-label') === label || node.title === label || node.textContent?.trim() === label);
  if (!match) throw new Error(`找不到按钮：${label}`);
  return match;
}

async function click(label: string, scope?: ParentNode) {
  await act(async () => button(label, scope).click());
}

async function openFullscreen() {
  await act(async () => root.render(<App onReady={ready} />));
  await click('打开仓库 Alpha');
  await click('展开代码差异');
  return document.querySelector('.diff-fullscreen-dialog')!;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  localStorage.setItem('esaygit.recent.v1', JSON.stringify([workspace]));
  vi.spyOn(git, 'open').mockResolvedValue(snapshot());
  vi.spyOn(git, 'diff').mockResolvedValue(currentDiff);
  vi.spyOn(git, 'comparison').mockResolvedValue({
    diff: '@@ -1 +1 @@\n-current old\n+current new\n',
    unchanged: null,
    binary: false,
    originalExists: true,
    modifiedExists: true,
  });
  vi.spyOn(git, 'fileHistory').mockResolvedValue({
    entries: historyEntries,
    more: false,
  });
  vi.spyOn(git, 'fileHistoryComparison').mockResolvedValue(historyComparison);
  vi.spyOn(git, 'commitDiff').mockResolvedValue(historyPatch);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('代码差异全屏弹窗文件历史', () => {
  it('默认不加载历史，展开文件历史后可查看历史提交的左右比对与统一视图并返回当前更改', async () => {
    const dialog = await openFullscreen();
    expect(git.fileHistory).not.toHaveBeenCalled();
    expect(dialog.querySelector('.diff-history-sidebar')).toBeNull();

    await click('文件历史', dialog);
    expect(git.fileHistory).toHaveBeenCalledWith(workspace.path, 'src/app.ts', 100);
    const sidebar = dialog.querySelector('.diff-history-sidebar')!;
    expect(sidebar.textContent).toContain('当前更改');
    expect(sidebar.textContent).toContain('2026-11-10');
    expect(sidebar.textContent).toContain('2026-10-01');
    expect(sidebar.textContent).toContain('+12');
    expect(sidebar.textContent).toContain('-9');
    expect(sidebar.textContent).toContain('refactor: 重命名并优化入口');
    expect(sidebar.textContent).toContain('src/legacy.ts → src/app.ts');

    const commitRow = Array.from(sidebar.querySelectorAll('button')).find(node => node.textContent?.includes('refactor: 重命名并优化入口'))!;
    await act(async () => commitRow.click());

    expect(git.fileHistoryComparison).toHaveBeenCalledWith(
      workspace.path,
      historyEntries[0].before,
      historyEntries[0].after,
      null,
    );
    expect(git.commitDiff).toHaveBeenCalledWith(workspace.path, historyEntries[0].hash, 'src/app.ts');
    expect(dialog.querySelector('.diff-history-banner')?.textContent).toContain('aaaaaaaa');
    expect(dialog.querySelector('.diff-history-banner')?.textContent).toContain('refactor: 重命名并优化入口');
    expect(dialog.querySelector('[aria-label="撤回当前文件更改"]')).toBeNull();
    expect(dialog.querySelector('[aria-label="撤回变更块 1"]')).toBeNull();
    expect(dialog.querySelector('.split-source-original .split-source-heading')?.textContent).toContain('提交前');
    expect(dialog.querySelector('.split-source-modified .split-source-heading')?.textContent).toContain('提交 · aaaaaaaa');
    expect(dialog.querySelector('.split-source-original .source-line.removed code')?.textContent).toBe('legacy line');
    expect(dialog.querySelector('.split-source-modified .source-line.added code')?.textContent).toBe('renamed line 1');
    expect(dialog.querySelector('.diff-add')?.textContent).toBe('+2');
    expect(dialog.querySelector('.diff-remove')?.textContent).toBe('−1');

    // 切换到统一视图查看历史 patch，再双击历史卡片切回左右比对完整源码
    await click('统一视图', dialog);
    expect(dialog.querySelector('.code-line.removed code')?.textContent).toBe('legacy line');
    expect(dialog.querySelector('.code-line.added code')?.textContent).toBe('renamed line 1');
    expect(dialog.querySelector('.diff-footer')?.textContent).toContain('历史提交 · aaaaaaaa');

    await act(async () => {
      commitRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(dialog.querySelector('.split-source-original')).not.toBeNull();

    // 关闭侧栏后仍保留当前查看的历史提交和返回入口
    await click('关闭文件历史', dialog);
    expect(dialog.querySelector('.diff-history-sidebar')).toBeNull();
    expect(dialog.querySelector('.diff-history-banner')?.textContent).toContain('返回当前更改');

    // 返回当前更改后恢复工作区差异和文件操作按钮
    await click('返回当前更改', dialog);
    expect(dialog.querySelector('.diff-history-banner')).toBeNull();
    expect(dialog.querySelector('[aria-label="撤回当前文件更改"]')).not.toBeNull();
    expect(dialog.querySelector('.split-source-modified .source-line.added code')?.textContent).toBe('current new');
  });

  it('支持加载更早提交、搜索过滤以及切换文件时重置并重新读取历史', async () => {
    const page1: FileHistoryPage = { entries: [historyEntries[0]], more: true };
    const page2: FileHistoryPage = { entries: historyEntries, more: false };
    const utilsPage: FileHistoryPage = {
      entries: [{
        hash: 'cccccccccccccccccccccccccccccccccccccccc',
        author: '林岚',
        date: '2026-11-11T11:00:00+08:00',
        subject: 'feat: 添加工具函数',
        path: 'src/utils.ts',
        oldPath: null,
        status: 'A',
        before: null,
        after: '3333333333333333333333333333333333333333',
        added: 8,
        removed: 0,
      }],
      more: false,
    };
    vi.mocked(git.fileHistory)
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce(page2)
      .mockResolvedValueOnce(utilsPage);

    const dialog = await openFullscreen();
    await click('文件历史', dialog);
    const sidebar = dialog.querySelector('.diff-history-sidebar')!;
    expect(sidebar.textContent).toContain('refactor: 重命名并优化入口');
    expect(sidebar.textContent).not.toContain('feat: 初始化入口文件');

    await click('加载更早的提交', sidebar);
    expect(git.fileHistory).toHaveBeenNthCalledWith(2, workspace.path, 'src/app.ts', 200);
    expect(sidebar.textContent).toContain('feat: 初始化入口文件');
    expect(sidebar.textContent).toContain('已显示全部历史提交');

    // 本地搜索按提交、作者、日期或哈希过滤
    const search = sidebar.querySelector<HTMLInputElement>('[aria-label="搜索文件提交历史"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(search, '2026-10-01');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(sidebar.textContent).toContain('feat: 初始化入口文件');
    expect(sidebar.textContent).not.toContain('refactor: 重命名并优化入口');

    const commitRow = Array.from(sidebar.querySelectorAll('button')).find(node => node.textContent?.includes('feat: 初始化入口文件'))!;
    await act(async () => commitRow.click());
    expect(dialog.querySelector('.diff-history-banner')).not.toBeNull();

    // 切换文件后回到新文件的当前更改并加载新文件历史
    await click('下一个文件', dialog);
    expect(dialog.querySelector('.diff-history-banner')).toBeNull();
    expect(git.fileHistory).toHaveBeenLastCalledWith(workspace.path, 'src/utils.ts', 100);
    expect(dialog.querySelector('.diff-history-sidebar')?.textContent).toContain('feat: 添加工具函数');
  });

  it('代码差异面板放大弹窗中也显示文件历史按钮，可查看历史改动并双击进入左右比对', async () => {
    await act(async () => root.render(<App onReady={ready} />));
    await click('打开仓库 Alpha');
    const panel = host.querySelector('[data-eg-panel="diff"]')!;
    await click('最大化代码差异面板', panel);
    expect(panel.classList.contains('eg-panel--maximized')).toBe(true);

    const historyToggle = button('文件历史', panel);
    expect(historyToggle.textContent).toContain('文件历史');
    await act(async () => historyToggle.click());

    const sidebar = panel.querySelector('.diff-history-sidebar')!;
    expect(sidebar.textContent).toContain('refactor: 重命名并优化入口');

    const commitRow = Array.from(sidebar.querySelectorAll('button')).find(node => node.textContent?.includes('refactor: 重命名并优化入口'))!;
    await act(async () => commitRow.click());

    expect(git.commitDiff).toHaveBeenCalledWith(workspace.path, historyEntries[0].hash, 'src/app.ts');
    expect(panel.querySelector('.diff-history-banner')?.textContent).toContain('aaaaaaaa');
    expect(panel.querySelector('.code-line.removed code')?.textContent).toBe('legacy line');
    expect(panel.querySelector('.code-line.added code')?.textContent).toBe('renamed line 1');
    expect(panel.querySelector('[aria-label="撤回变更块 1"]')).toBeNull();
    expect(panel.querySelector('.diff-add')?.textContent).toBe('+2');
    expect(panel.querySelector('.diff-remove')?.textContent).toBe('−1');

    // 双击历史提交卡片直接打开全屏左右比对，并保留历史侧栏和当前提交
    await act(async () => {
      commitRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    const fullscreen = document.querySelector('.diff-fullscreen-dialog')!;
    expect(fullscreen.querySelector('.diff-history-sidebar')).not.toBeNull();
    expect(fullscreen.querySelector('.diff-history-banner')?.textContent).toContain('aaaaaaaa');
    expect(fullscreen.querySelector('.split-source-modified .source-line.added code')?.textContent).toBe('renamed line 1');

    // 关闭全屏后，在放大弹窗中点击工作区可切回实时差异
    await click('退出全屏差异', fullscreen);
    await click('工作区', panel);
    expect(panel.querySelector('.diff-history-banner')).toBeNull();
    expect(panel.querySelector('.code-line.added code')?.textContent).toBe('current new');
  });

  it('点击工作区或暂存区切回实时差异，无历史记录展示空态且失败支持重试', async () => {
    vi.mocked(git.fileHistory)
      .mockRejectedValueOnce(new Error('读取历史失败'))
      .mockResolvedValueOnce({ entries: [], more: false });

    const dialog = await openFullscreen();
    await click('文件历史', dialog);
    const sidebar = dialog.querySelector('.diff-history-sidebar')!;
    expect(sidebar.textContent).toContain('读取历史失败');

    await click('重试', sidebar);
    expect(sidebar.textContent).toContain('暂无历史提交');
  });
});
