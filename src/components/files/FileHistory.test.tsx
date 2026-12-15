// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { git, type FileComparison, type FileHistoryEntry, type RepositorySnapshot } from '../../services/git';
import { FileHistory } from './FileHistory';

vi.mock('./CodeEditor', () => ({ default: ({ content, readOnly }: { content: string; readOnly: boolean }) => <textarea readOnly={readOnly} value={content} /> }));
let host: HTMLDivElement;
let root: Root;
const file = 'new.ts';
const snapshot = { path: 'repo', head: 'head', branch: 'main', files: [{ path: file }] } as RepositorySnapshot;
const latest: FileHistoryEntry = { hash: 'abcdef123', date: '2026-12-15T10:00:00+08:00', author: '张三', subject: '重命名', path: file, oldPath: 'old.ts', status: 'R', before: 'two', after: 'three', added: 1, removed: 0 };
const first: FileHistoryEntry = { ...latest, hash: 'fe1234567', author: '李四', subject: '初始', path: 'old.ts', oldPath: null, status: 'A', before: null, after: 'one' };
const result: FileComparison = { binary: false, diff: '', unchanged: 'same', originalExists: true, modifiedExists: true };
const entries = () => host.querySelectorAll<HTMLButtonElement>('.fh-entry');
const click = async (text: string) => act(async () => Array.from(host.querySelectorAll('button')).find(item => item.textContent === text)!.click());
const render = () => act(async () => root.render(<FileHistory file={file} snapshot={snapshot} dirty />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(git, 'fileHistory').mockResolvedValue({ entries: [latest, first], more: false });
  vi.spyOn(git, 'fileHistoryComparison').mockResolvedValue(result);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('按日期分组，显示重命名前后路径，支持任意版本和磁盘对比', async () => {
  await render();
  expect(host.querySelectorAll('.fh-list h3')).toHaveLength(1);
  expect(host.textContent).toContain('草稿已保留');
  expect(git.fileHistoryComparison).toHaveBeenLastCalledWith('repo', 'two', 'three', null);
  expect(Array.from(host.querySelectorAll('.split-source-path'), item => item.textContent)).toEqual(['old.ts', file]);
  await act(async () => entries()[1].click());
  await click('选择两个版本对比');
  await act(async () => entries()[0].click());
  expect(git.fileHistoryComparison).toHaveBeenLastCalledWith('repo', 'one', 'three', null);
  await click('对比工作区');
  expect(git.fileHistoryComparison).toHaveBeenLastCalledWith('repo', 'three', null, file);
  await act(async () => { entries()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(git.fileHistoryComparison).toHaveBeenLastCalledWith('repo', 'one', 'one', null);
  expect(host.querySelector('textarea')?.readOnly).toBe(true);
});

it('打开长文件时自动滚到第一处变更', async () => {
  const lines = Array.from({ length: 120 }, (_, index) => ' line ' + index).join('\n');
  vi.mocked(git.fileHistoryComparison).mockResolvedValueOnce({ ...result, unchanged: null,
    diff: '@@ -1,121 +1,121 @@\n' + lines + '\n-old\n+new\n' });
  await render();
  expect(host.querySelector('.split-source-scroll')!.scrollTop).toBeGreaterThan(0);
  expect(host.querySelector('.source-line.added')?.textContent).toContain('new');
  expect(host.querySelector('[aria-label="变更位置"]')?.textContent).toBe('1/1');
});

it('筛选作者后忽略迟到的旧版本响应', async () => {
  let resolve!: (value: FileComparison) => void;
  vi.mocked(git.fileHistoryComparison).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render();
  const input = host.querySelector('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '李四');
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(entries()).toHaveLength(1);
  expect(git.fileHistoryComparison).toHaveBeenLastCalledWith('repo', null, 'one', null);
  await act(async () => resolve({ ...result, binary: true }));
  expect(host.textContent).not.toContain('无法展示文本内容');
  expect(host.querySelector('.split-diff')).toBeTruthy();
});

it('无提交时可查看工作区新文件，历史加载错误可以重试', async () => {
  vi.mocked(git.fileHistory).mockRejectedValueOnce('读取失败').mockResolvedValueOnce({ entries: [], more: false });
  await render();
  expect(host.textContent).toContain('读取失败');
  await click('重试');
  expect(host.textContent).toContain('暂无此文件的提交');
  expect(git.fileHistoryComparison).toHaveBeenLastCalledWith('repo', null, null, file);
});
