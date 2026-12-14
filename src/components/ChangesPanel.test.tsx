// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangesPanel } from './ChangesPanel';
import { ChangesSearch } from './ChangesSearch';
import { emptyRepository, type GitFile } from '../services/git';
import { project } from '../services/project';
import type { RepositoryTask } from '../services/useRepository';

const file = (path: string, changes: Partial<GitFile> = {}): GitFile => ({ path, oldPath: null, indexStatus: ' ', worktreeStatus: 'M', staged: false, unstaged: true, untracked: false, conflicted: false, ...changes });
const files = [file('a.ts'), file('b.ts'), file('c.ts'), file('both.ts', { staged: true })];
const stage = vi.fn(); const unstage = vi.fn(); const discard = vi.fn(); const commit = vi.fn(async () => true); const notify = vi.fn();
let host: HTMLDivElement; let root: Root;
function Harness({ entries = files, task = null, canPush = false, path = 'X:/QA/project' }: { entries?: GitFile[]; task?: RepositoryTask | null; canPush?: boolean; path?: string }) {
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState<{ path: string; staged: boolean } | null>(null);
  return <><ChangesSearch query={filter} onQueryChange={setFilter} /><ChangesPanel snapshot={{ ...emptyRepository(), path, files: entries }} filter={filter} selected={preview?.path ?? null} selectedStaged={preview?.staged} message={message} onMessageChange={setMessage} onSelect={(path, staged) => setPreview({ path, staged })} onStage={stage} onUnstage={unstage} onDiscard={discard} onResolveConflict={() => {}} onCommit={commit} canPush={canPush} pushTitle="推送" onPush={() => {}} onGenerateCommitMessage={() => {}} generatingCommitMessage={false} busy={Boolean(task)} activeOperation={task} notify={notify} /></>;
}
function button(label: string) { return Array.from(host.querySelectorAll('button')).find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label)!; }
async function choose(path: string, options: MouseEventInit = {}, staged = false) {
  const node = host.querySelector<HTMLButtonElement>(`[aria-label="选择${staged ? '已暂存' : '未暂存'}文件 ${path}"]`)!;
  await act(async () => node.dispatchEvent(new MouseEvent('click', { bubbles: true, ...options })));
}
async function input(selector: string, value: string) {
  const node = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  Object.getOwnPropertyDescriptor(node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(node, value);
  await act(async () => node.dispatchEvent(new Event('input', { bubbles: true })));
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('仅在对应区域标记已删除的文件名，目录和冲突文件不显示删除线', async () => {
  await act(async () => root.render(<Harness entries={[
    file('src/pending.ts', { indexStatus: 'M', worktreeStatus: 'D', staged: true }),
    file('src/staged.ts', { indexStatus: 'D', worktreeStatus: ' ', staged: true, unstaged: false }),
    file('src/conflicted.ts', { indexStatus: 'D', worktreeStatus: 'D', conflicted: true }),
  ]} />));

  const pending = button('选择未暂存文件 src/pending.ts');
  const staged = button('选择已暂存文件 src/staged.ts');
  expect(pending.querySelector('.file-label strong del')?.textContent).toBe('pending.ts');
  expect(staged.querySelector('.file-label strong del')?.textContent).toBe('staged.ts');
  expect(pending.querySelector('.file-label small')?.textContent).toBe('src');
  expect(pending.querySelector('.file-label small del')).toBeNull();
  expect(pending.querySelector('.file-status')?.textContent).toBe('D');
  const stagedModification = button('选择已暂存文件 src/pending.ts');
  expect(stagedModification.querySelector('del')).toBeNull();
  expect(stagedModification.querySelector('.file-status')?.textContent).toBe('M');
  expect(button('选择未暂存文件 src/conflicted.ts').querySelector('del')).toBeNull();
  expect(button('选择未暂存文件 src/conflicted.ts').querySelector('.file-status')?.textContent).toBe('冲突');
});

describe('文件批量操作', () => {
  it('不显示复选框，Ctrl 取消选择不会留下预览选中背景，Shift 仍可连选', async () => {
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    await choose('a.ts'); await choose('c.ts', { ctrlKey: true });
    await act(async () => button('暂存所选').click());
    expect(stage).toHaveBeenLastCalledWith(['a.ts', 'c.ts']);
    await choose('c.ts', { ctrlKey: true });
    const deselected = button('选择未暂存文件 c.ts');
    expect(deselected.getAttribute('aria-pressed')).toBe('false');
    expect(deselected.closest('.file-row')!.classList.contains('selected')).toBe(false);
    expect(host.querySelectorAll('.file-row.selected')).toHaveLength(1);
    await choose('a.ts'); await choose('c.ts', { shiftKey: true });
    expect(host.querySelectorAll('.file-row.selected')).toHaveLength(3);
    expect(button('选择未暂存文件 c.ts').getAttribute('aria-pressed')).toBe('true');
    await act(async () => button('暂存所选').click());
    expect(stage).toHaveBeenLastCalledWith(['a.ts', 'b.ts', 'c.ts']);
  });
  it('Ctrl 多选和 Shift 连选只操作所选文件，撤回沿用预览确认流程', async () => {
    await choose('a.ts'); await choose('c.ts', { shiftKey: true });
    expect(host.querySelector('[aria-label="批量文件操作"]')?.textContent).toContain('已选 3 项');
    await act(async () => button('暂存所选').click());
    expect(stage).toHaveBeenLastCalledWith(['a.ts', 'b.ts', 'c.ts']);
    await choose('b.ts', { ctrlKey: true });
    await act(async () => button('撤回所选').click());
    expect(discard).toHaveBeenLastCalledWith(['a.ts', 'c.ts'], 'selection');
  });
  it('已暂存与未暂存的同一文件各自选择，过滤后清除批量范围', async () => {
    await choose('both.ts'); await choose('both.ts', {}, true);
    expect(button('选择未暂存文件 both.ts').getAttribute('aria-pressed')).toBe('false');
    await act(async () => button('取消暂存所选').click());
    expect(unstage).toHaveBeenCalledWith(['both.ts']);
    await act(async () => button('搜索变更文件').click());
    await input('[aria-label="筛选变更文件"]', 'a.ts');
    expect(host.querySelector('[aria-label="批量文件操作"]')).toBeNull();
  });
  it('仓库刷新移除已消失的选择，冲突文件禁用批量暂存与撤回', async () => {
    await choose('a.ts');
    await act(async () => root.render(<Harness entries={[file('conflict.ts', { conflicted: true })]} />));
    expect(host.querySelector('[aria-label="批量文件操作"]')).toBeNull();
    await choose('conflict.ts');
    expect(button('暂存所选').disabled).toBe(true);
    expect(button('撤回所选').disabled).toBe(true);
  });
});

describe('提交表单反馈', () => {
  it('有未解决冲突时通过提示说明禁用提交，并阻止快捷键提交，不渲染底部提示文字', async () => {
    await input('textarea', 'should not commit');
    await act(async () => root.render(<Harness entries={[file('a.ts', { staged: true }), file('conflict.ts', { conflicted: true })]} />));
    expect(host.querySelector('#commit-disabled-reason')).toBeNull();
    expect(button('提交更改').title).toBe('请先解决冲突文件');
    expect(button('提交更改').disabled).toBe(true);
    await act(async () => host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })));
    expect(commit).not.toHaveBeenCalled();
  });
  it('无输入内容时不显示提交按钮，输入后展示提交图标按钮，提交成功后切换为推送按钮', async () => {
    expect(host.querySelector('#commit-disabled-reason')).toBeNull();
    expect(host.querySelector('[aria-label="提交更改"]')).toBeNull();
    expect(host.querySelector('[aria-label="推送当前分支"]')).toBeNull();
    await act(async () => root.render(<Harness canPush />));
    expect(host.querySelector('[aria-label="AI 生成提交信息"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="推送当前分支"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="提交更改"]')).toBeNull();
    expect(host.querySelector<HTMLTextAreaElement>('textarea')!.style.height).toBe('78px');
    await input('textarea', 'feat: improve UX\n\nDetails');
    expect(host.querySelector('[aria-label="提交更改"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="推送当前分支"]')).toBeNull();
    expect(button('提交更改').disabled).toBe(false);
    await act(async () => button('提交更改').click());
    expect(commit).toHaveBeenCalledWith('feat: improve UX\n\nDetails');
    expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
    expect(host.querySelector('[aria-label="推送当前分支"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="提交更改"]')).toBeNull();
  });
  it('暂存、推送期间不把提交按钮显示成正在提交', async () => {
    await input('textarea', 'wip');
    await act(async () => root.render(<Harness task={{ kind: 'stage', label: '正在暂存 2 个文件…' }} />));
    expect(host.querySelector('.commit-button .spin')).toBeNull();
    expect(button('提交更改').title).toBe('正在暂存 2 个文件…');
    await input('textarea', '');
    await act(async () => root.render(<Harness canPush task={{ kind: 'push', label: '正在推送当前分支…' }} />));
    expect(host.querySelector('.push-commit-button .spin')).not.toBeNull();
    expect(host.querySelector('.commit-button .spin')).toBeNull();
    await act(async () => root.render(<Harness task={{ kind: 'commit', label: '正在创建提交…' }} />));
    expect(host.querySelector('.commit-button .spin')).not.toBeNull();
  });
  it('无内容时与生成按钮等高，有内容后展开并随内容增高，清空恢复紧凑高度', async () => {
    const node = host.querySelector<HTMLTextAreaElement>('textarea')!;
    let measured = 20;
    vi.spyOn(node, 'scrollHeight', 'get').mockImplementation(() => measured);
    expect(node.style.height).toBe('36px');
    measured = 20; await input('textarea', 'title');
    expect(node.style.height).toBe('78px');
    measured = 110; await input('textarea', 'title\n\nbody');
    expect(node.style.height).toBe('112px');
    measured = 1000; await input('textarea', 'long body');
    expect(node.style.height).toBe('148px');
    measured = 20; await input('textarea', '');
    expect(node.style.height).toBe('36px');
  });
});

describe('文件右键菜单', () => {
  function menuItem(label: string) {
    return Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'))
      .find(node => node.textContent?.trim() === label)!;
  }
  async function openContextMenu(path: string, staged = false) {
    const node = host.querySelector<HTMLButtonElement>(`[aria-label="选择${staged ? '已暂存' : '未暂存'}文件 ${path}"]`)!;
    await act(async () => node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })));
  }

  it('未暂存与已暂存文件支持打开所在位置、复制文件绝对路径和复制文件路径', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const reveal = vi.spyOn(project, 'revealEntry').mockResolvedValue();
    const entryPath = vi.spyOn(project, 'entryPath').mockImplementation(async (_repo, target) => `X:\\QA\\project\\${target.replaceAll('/', '\\')}`);

    await act(async () => root.render(<Harness entries={[
      file('src/pending.ts'),
      file('src/staged.ts', { indexStatus: 'M', worktreeStatus: ' ', staged: true, unstaged: false }),
    ]} />));

    await openContextMenu('src/pending.ts', false);
    expect(document.body.querySelector('[role="menu"] .context-menu-heading')?.textContent).toBe('src/pending.ts');
    await act(async () => menuItem('打开文件所在位置').click());
    expect(reveal).toHaveBeenCalledWith('X:/QA/project', 'src/pending.ts');
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    await openContextMenu('src/pending.ts', false);
    await act(async () => menuItem('复制文件绝对路径').click());
    expect(entryPath).toHaveBeenCalledWith('X:/QA/project', 'src/pending.ts');
    expect(writeText).toHaveBeenLastCalledWith('X:\\QA\\project\\src\\pending.ts');
    expect(notify).toHaveBeenLastCalledWith('已复制文件绝对路径');

    await openContextMenu('src/staged.ts', true);
    await act(async () => menuItem('复制文件路径').click());
    expect(writeText).toHaveBeenLastCalledWith('src/staged.ts');
    expect(notify).toHaveBeenLastCalledWith('已复制文件路径');

    const stagedButton = button('选择已暂存文件 src/staged.ts');
    await act(async () => stagedButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })));
    await act(async () => menuItem('打开文件所在位置').click());
    expect(reveal).toHaveBeenLastCalledWith('X:/QA/project', 'src/staged.ts');
  });

  it('操作失败时通过提示反馈，文件从列表消失后自动关闭菜单', async () => {
    vi.spyOn(project, 'revealEntry').mockRejectedValue(new Error('文件及其所在目录已不存在。'));
    await openContextMenu('a.ts', false);
    await act(async () => menuItem('打开文件所在位置').click());
    expect(notify).toHaveBeenLastCalledWith('操作失败：文件及其所在目录已不存在。', true);

    await openContextMenu('a.ts', false);
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => root.render(<Harness entries={[file('b.ts')]} />));
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });
});
