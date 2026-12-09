// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window as TestWindow } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriEvents from '@tauri-apps/api/event';
import App from './App';
import * as service from './services/git';
import { appStorage } from './services/storage';
import * as storageService from './services/storage';
import { project } from './services/project';
import { defaultPanelLayout, PANEL_LAYOUT_STORAGE_KEY } from './layout/model';

const ready = () => {};
vi.mock('./components/WindowControls', () => ({ WindowControls: () => null }));
vi.mock('@tauri-apps/api/event', { spy: true });
const workspace = { ...service.emptyRepository(), name: 'Project', path: 'X:/Projects/Project', branch: 'main' };
let host: HTMLDivElement;
let root: Root;
function button(label: string) {
  const node = Array.from(document.querySelectorAll('button')).find(item => item.getAttribute('aria-label') === label || item.textContent === label);
  if (!node) throw new Error(`找不到按钮：${label}`);
  return node;
}
async function click(label: string) { await act(async () => button(label).click()); }
async function change(id: string, value: string) {
  const input = document.getElementById(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  await act(async () => input.dispatchEvent(new Event('input', { bubbles: true })));
}
async function render() { await act(async () => root.render(<App onReady={ready} />)); }
async function openWorkspace() {
  localStorage.setItem('esaygit.recent.v1', JSON.stringify([workspace]));
  await render(); await click('打开仓库 Project');
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  vi.spyOn(service, 'isDesktop').mockReturnValue(true);
  vi.spyOn(storageService, 'readAiApiKey').mockReturnValue('');
  vi.spyOn(storageService, 'saveAiApiKey').mockResolvedValue();
  vi.spyOn(service.git, 'bootstrap').mockResolvedValue({ gitAvailable: true, gitVersion: 'git test', error: null });
  vi.spyOn(appStorage, 'getItem').mockImplementation(key => localStorage.getItem(key));
  vi.spyOn(appStorage, 'setItem').mockImplementation((key, value) => localStorage.setItem(key, value));
  vi.spyOn(service.git, 'open').mockResolvedValue(workspace);
  vi.spyOn(service.git, 'clone').mockResolvedValue(workspace);
  vi.spyOn(service.git, 'cancelClone').mockResolvedValue();
  vi.spyOn(service.git, 'initialize').mockResolvedValue(workspace);
  vi.spyOn(service.git, 'stashes').mockResolvedValue([]);
  vi.spyOn(service.git, 'diff').mockResolvedValue('');
  vi.spyOn(service.git, 'remotes').mockResolvedValue([]);
  vi.spyOn(service.git, 'configureRemote').mockResolvedValue({ ...workspace, remote: 'https://host/project.git' });
  vi.spyOn(project, 'scripts').mockResolvedValue({ packageFound: false, manager: 'npm', scripts: [] });
  vi.spyOn(project, 'files').mockResolvedValue({ entries: [], truncated: false });
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('侧栏直接打开隐藏面板', () => {
  it('自动显示、定位并保存面板，不打开布局对话框且保留顺序和尺寸', async () => {
    const layout = { ...defaultPanelLayout(), hidden: ['changes', 'diff', 'branches', 'commits', 'activity'], sizes: { diff: { span: 8, height: 460 } } };
    localStorage.setItem(PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    await openWorkspace();
    expect(Array.from(host.querySelectorAll('.main-nav button')).map(node => node.getAttribute('aria-label'))).toEqual(['工作区变更', '代码差异', '分支', '提交记录', '项目文件', '项目笔记']);
    for (const [label, id] of [['工作区变更', 'changes'], ['代码差异', 'diff'], ['分支', 'branches'], ['提交记录', 'commits']]) {
      expect(host.querySelector(`[data-eg-panel="${id}"]`)).toBeNull();
      await click(label);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 95)); });
      expect(host.querySelector(`[data-eg-panel="${id}"]`)?.classList.contains('panel-highlight')).toBe(true);
      expect(host.querySelector('[role="dialog"]')).toBeNull();
      expect(button(label).getAttribute('aria-current')).toBe('page');
      expect(host.querySelectorAll('.main-nav [aria-current="page"]')).toHaveLength(1);
    }
    const saved = JSON.parse(localStorage.getItem(PANEL_LAYOUT_STORAGE_KEY)!);
    expect(saved.hidden).toEqual(['activity']); expect(saved.order).toEqual(layout.order); expect(saved.sizes).toEqual(layout.sizes);
  });

  it('一键显示并最大化项目文件，关闭文件编辑器后可按 Esc 还原', async () => {
    const layout = { ...defaultPanelLayout(), hidden: ['files', 'activity'], sizes: { files: { span: 6, height: 420 } } };
    localStorage.setItem(PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    vi.mocked(project.files).mockResolvedValue({ entries: [{ name: 'README.md', path: 'README.md', directory: false, blocked: false, ignored: false }], truncated: false });
    const readFile = vi.spyOn(project, 'readFile').mockResolvedValue({ content: 'Project', revision: '1', bom: false, lineEnding: 'lf', reason: null });
    await openWorkspace();

    const selector = '[data-eg-panel="files"]';
    expect(host.querySelector(selector)).toBeNull();
    const shortcut = button('项目文件');
    shortcut.focus();
    await click('项目文件');
    const panel = host.querySelector(`${selector}.eg-panel--maximized`);
    expect(panel?.getAttribute('aria-modal')).toBe('true');
    expect(panel?.querySelector('.project-file-changes [role="status"]')?.textContent).toBe('暂无文件变更');
    expect(panel?.querySelector('[aria-label="变更文件定位"]')).toBeNull();
    expect(shortcut.getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).toBe(button('还原项目文件面板'));

    await click('打开文件 README.md');
    expect(readFile).toHaveBeenCalledWith(workspace.path, 'README.md');
    expect(document.querySelector('[aria-label="项目文件编辑器"]')).not.toBeNull();
    const escape = () => act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await escape();
    expect(document.querySelector('[aria-label="项目文件编辑器"]')).toBeNull();
    expect(host.querySelector('.eg-panel--maximized')).toBe(panel);
    await escape();
    expect(host.querySelector('.eg-panel--maximized')).toBeNull();
    expect(host.querySelector(selector)).toBe(panel);
    expect(document.activeElement).toBe(shortcut);
    expect(JSON.parse(localStorage.getItem(PANEL_LAYOUT_STORAGE_KEY)!)).toEqual({ ...layout, hidden: ['activity'] });
  });

  it('未打开仓库时从项目文件入口打开仓库选择', async () => {
    await render();
    await click('项目文件');
    expect(host.querySelector('[role="dialog"][aria-label="打开一个 Git 仓库"]')).not.toBeNull();
    expect(project.files).not.toHaveBeenCalled();
  });

  it('在独立窗口复用编辑器，关闭后保留主窗口的项目文件面板', async () => {
    vi.mocked(project.files).mockResolvedValue({ entries: ['README.md', 'second.txt'].map(path => ({
      name: path, path, directory: false, blocked: false, ignored: false,
    })), truncated: false });
    vi.spyOn(project, 'readFile').mockResolvedValue({ content: 'Project', revision: '1', bom: false, lineEnding: 'lf', reason: null });
    const popup = new TestWindow({ url: 'http://localhost/file-editor.html' });
    popup.document.body.innerHTML = '<div id="root"></div>';
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const invoke = vi.spyOn(service, 'invokeCommand').mockResolvedValue(undefined);
    let closeWindow: () => void = () => { throw new Error('编辑器关闭事件未注册'); };
    vi.spyOn(tauriEvents, 'listen').mockImplementation(async (event, handler) => {
      if (event === 'easygit://file-editor-close-requested') closeWindow = () => handler({ event, id: 0, payload: undefined as never });
      return () => {};
    });
    try {
      localStorage.setItem('esaygit.recent.v1', JSON.stringify([workspace]));
      await act(async () => root.render(<App onReady={ready} nativeFileEditor />));
      await click('打开仓库 Project');
      await click('项目文件');
      await click('打开文件 README.md');
      expect(popup.document.querySelector('main[aria-label="项目文件编辑器"] .editor-file-path')?.textContent).toBe('README.md');
      expect(document.querySelector('[aria-label="项目文件编辑器"]')).toBeNull();

      await click('打开文件 second.txt');
      expect(popup.document.querySelector('.editor-file-path')?.textContent).toBe('second.txt');
      expect(open).toHaveBeenCalledTimes(1);
      await act(async () => closeWindow());
      expect(invoke).toHaveBeenLastCalledWith('set_file_editor_visibility', { visible: false });
      expect(popup.document.querySelector('.file-editor-window')).toBeNull();
      expect(host.querySelector('.eg-panel--files.eg-panel--maximized')).not.toBeNull();
    } finally {
      await act(async () => root.render(null));
      await popup.happyDOM.close();
    }
  });

  it('仅最大化时显示根目录粘贴，目录菜单粘贴到选中目录并刷新文件树', async () => {
    let added = false;
    vi.mocked(project.files).mockImplementation(async (_path, directory = '') => ({
      entries: directory === '' ? [{ name: 'docs', path: 'docs', directory: true, blocked: false, ignored: false }] :
        added ? [{ name: 'pasted.txt', path: 'docs/pasted.txt', directory: false, blocked: false, ignored: false }] : [],
      truncated: false,
    }));
    const paste = vi.spyOn(project, 'pasteEntries').mockImplementation(async (_path, directory) => {
      if (directory === 'docs') added = true;
      return { count: 1, pasteError: null, snapshot: null, refreshError: null };
    });
    await openWorkspace();
    expect(host.querySelector('[aria-label="粘贴到项目根目录"]')).toBeNull();
    await click('项目文件');
    const tools = host.querySelector('[data-eg-panel="files"] .files-toolbar');
    expect(tools?.firstElementChild?.getAttribute('aria-label')).toBe('粘贴到项目根目录');
    await click('粘贴到项目根目录');
    expect(paste).toHaveBeenCalledWith(workspace.path, '');

    const menu = async (label: string) => {
      await act(async () => button(label).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      return document.querySelector('[role="menu"][aria-label="项目文件操作"]')!;
    };
    await click('目录 docs');
    expect((await menu('目录 docs')).textContent).toContain('粘贴');
    await click('粘贴');
    expect(paste).toHaveBeenLastCalledWith(workspace.path, 'docs');
    expect(button('打开文件 docs/pasted.txt')).toBeTruthy();
    expect((await menu('打开文件 docs/pasted.txt')).textContent).not.toContain('粘贴');
  });

  it('在项目文件标题显示变更数，按目录顺序定位并重新展开折叠目录', async () => {
    vi.mocked(project.files).mockImplementation(async (_path, directory = '', showIgnored) => {
      const entries: [path: string, directory: boolean, ignored?: boolean][] = directory === '' ? [['src', true], ['docs', true], ['README.md', false]]
        : directory === 'src' ? [['src/deep', true, true]]
        : directory === 'src/deep' ? [['src/deep/changed.ts', false], ['src/deep/clean.ts', false], ['src/deep/ignored.ts', false, true]] : [];
      return { entries: entries.filter(([, , ignored]) => showIgnored || !ignored).map(([path, directory, ignored = false]) => ({ name: path.split('/').at(-1)!, path, directory, blocked: false, ignored })), truncated: false };
    });
    await openWorkspace();
    expect(button('目录 src').getAttribute('aria-expanded')).toBe('false');
    const search = host.querySelector<HTMLInputElement>('[aria-label="搜索项目文件"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'clean');
    await act(async () => search.dispatchEvent(new Event('input', { bubbles: true })));
    expect(host.querySelector('.project-search')).not.toBeNull();

    const change = { oldPath: null, indexStatus: ' ', worktreeStatus: 'M', staged: false, unstaged: true, untracked: false, conflicted: false };
    vi.mocked(service.git.open).mockResolvedValue({ ...workspace, revision: 'changed', files: [
      { ...change, path: 'src/deep/changed.ts' },
      { ...change, path: 'README.md', indexStatus: 'M', worktreeStatus: ' ', staged: true, unstaged: false },
      { ...change, path: 'docs/deleted.md', worktreeStatus: 'D' },
    ] });

    await click('项目文件');
    expect(search.value).toBe('');
    const summary = host.querySelector('#eg-panel-heading-files + .project-file-changes [role="status"]');
    expect(summary?.textContent).toBe('· 3 个文件修改');
    expect(button('目录 src').getAttribute('aria-expanded')).toBe('true');
    expect(button('目录 src/deep · 忽略').getAttribute('aria-expanded')).toBe('true');
    expect(button('目录 docs').getAttribute('aria-expanded')).toBe('false');
    expect(button('打开文件 src/deep/changed.ts · 修改').classList.contains('changed')).toBe(true);
    expect(button('打开文件 README.md · 修改').classList.contains('changed')).toBe(true);
    expect(button('打开文件 src/deep/clean.ts').classList.contains('changed')).toBe(false);
    expect(host.querySelector('[aria-label="打开文件 src/deep/ignored.ts · 忽略"]')).toBeNull();

    await click('目录 src');
    expect(button('目录 src').getAttribute('aria-expanded')).toBe('false');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'clean');
    await act(async () => search.dispatchEvent(new Event('input', { bubbles: true })));
    const viewport = host.querySelector<HTMLElement>('[data-eg-panel="files"] .project-tree-scroll')!;
    const scroll = vi.spyOn(viewport, 'scrollTo').mockImplementation(() => {});
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 200));
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 500, 100, 24));
    const next = button('下一个变更文件');
    next.focus();
    await click('下一个变更文件');
    const targetLabel = '打开文件 src/deep/changed.ts · 修改';
    expect(search.value).toBe('');
    expect(button(targetLabel).classList.contains('change-target')).toBe(true);
    expect(button(targetLabel).getAttribute('aria-current')).toBe('true');
    expect(scroll).toHaveBeenLastCalledWith({ top: 312, behavior: 'smooth' });
    expect(document.activeElement).toBe(next);
    expect(document.querySelector('[aria-label="项目文件编辑器"]')).toBeNull();

    await click('目录 src');
    await click('下一个变更文件');
    expect(button('目录 src').getAttribute('aria-expanded')).toBe('false');
    expect(button('打开文件 README.md · 修改').getAttribute('aria-current')).toBe('true');
    await click('下一个变更文件');
    expect(button(targetLabel).getAttribute('aria-current')).toBe('true');
    await click('上一个变更文件');
    expect(button('打开文件 README.md · 修改').getAttribute('aria-current')).toBe('true');

    await click('目录 src');
    await click('还原项目文件面板');
    await click('项目文件');
    expect(button(targetLabel).classList.contains('changed')).toBe(true);
    expect(host.querySelector('.project-tree-row.change-target')).toBeNull();
  });
});

describe('新用户仓库入口', () => {
  it('克隆时推导目录名称并在完成后打开，记录最近项目', async () => {
    await render(); await click('克隆仓库');
    await change('clone-url', 'git@host:owner/project.git');
    expect((document.getElementById('setup-name') as HTMLInputElement).value).toBe('project');
    await change('setup-name', 'my-project'); await change('clone-url', 'https://host/other.git');
    expect((document.getElementById('setup-name') as HTMLInputElement).value).toBe('my-project');
    await change('setup-directory', 'X:/Projects'); await click('克隆并打开');
    expect(service.git.clone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'clone', url: 'https://host/other.git', parent: 'X:/Projects', name: 'my-project' }), expect.any(Function));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector('[aria-label="当前项目与分支"]')?.textContent).toContain('Project');
    expect(JSON.parse(localStorage.getItem('esaygit.recent.v1')!)[0].path).toBe(workspace.path);
  });
  it('显示真实阶段、阻止重复提交和快捷键切走，取消后保留输入以便重试', async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(service.git.clone).mockImplementation((_request, progress) => {
      progress({ phase: '正在接收对象', percent: 42 });
      return new Promise((_resolve, failure) => { reject = failure; });
    });
    await render(); await click('克隆仓库');
    await change('clone-url', 'https://host/project.git'); await change('setup-directory', 'X:/Projects'); await click('克隆并打开');
    expect(host.querySelector('.setup-progress')?.textContent).toContain('42%');
    await act(async () => document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(service.git.clone).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'o', bubbles: true, cancelable: true })));
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('克隆仓库');
    await click('取消克隆');
    expect(service.git.cancelClone).toHaveBeenCalledWith(vi.mocked(service.git.clone).mock.calls[0][0].id);
    await act(async () => reject(new Error('克隆已取消，可以重新尝试。')));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('克隆已取消');
    expect((document.getElementById('clone-url') as HTMLInputElement).value).toBe('https://host/project.git');
    expect(button('克隆并打开').disabled).toBe(false);
  });
  it('初始化使用选择的现有目录和初始分支，失败后保留输入', async () => {
    vi.mocked(service.git.initialize).mockRejectedValueOnce(new Error('此目录已经位于 Git 仓库中'));
    await render(); await click('初始化仓库');
    await change('setup-directory', 'X:/Projects'); await change('setup-name', 'develop'); await click('初始化并打开');
    expect(service.git.initialize).toHaveBeenCalledWith('X:/Projects', 'develop');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('已经位于');
    expect((document.getElementById('setup-name') as HTMLInputElement).value).toBe('develop');
    await click('初始化并打开'); expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('远程地址配置', () => {
  it('新增远程地址，提交预览时的配置，保存后刷新列表和仓库状态', async () => {
    await openWorkspace();
    expect(host.querySelector('[aria-label="配置远程仓库"]')).toBeNull();
    expect(host.querySelector('[aria-label="对比分支代码"]')).toBeNull();
    await click('展开分支操作');
    expect(host.querySelector('[aria-label="对比分支代码"]')).not.toBeNull();
    await click('配置远程仓库'); await click('添加远程仓库');
    expect((document.getElementById('remote-name') as HTMLInputElement).value).toBe('origin');
    await change('remote-url', 'https://host/project.git');
    vi.mocked(service.git.remotes).mockResolvedValue([{ name: 'origin', fetchUrls: ['https://host/project.git'], pushUrls: ['https://host/project.git'] }]);
    await click('保存地址');
    expect(service.git.configureRemote).toHaveBeenCalledWith(workspace.path, { name: 'origin', url: 'https://host/project.git', expected: null });
    expect(host.querySelector('.remote-list')?.textContent).toContain('https://host/project.git');
    expect(button('获取远程更新').disabled).toBe(false);
  });
  it('修改保留原始配置以防止覆盖外部更新，移除需要确认', async () => {
    const remote = { name: 'origin', fetchUrls: ['https://host/old.git'], pushUrls: ['git@host:push.git'] };
    vi.mocked(service.git.remotes).mockResolvedValue([remote]);
    await openWorkspace(); await click('展开分支操作'); await click('配置远程仓库'); await click('修改远程 origin');
    await change('remote-url', 'https://host/new.git'); await click('保存地址');
    expect(service.git.configureRemote).toHaveBeenLastCalledWith(workspace.path, { name: 'origin', url: 'https://host/new.git', expected: remote });
    await click('移除远程 origin'); expect(service.git.configureRemote).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.remote-remove-note')?.textContent).toContain('本地分支、项目文件');
    await click('确认移除远程');
    expect(service.git.configureRemote).toHaveBeenLastCalledWith(workspace.path, { name: 'origin', url: null, expected: remote });
  });
});
