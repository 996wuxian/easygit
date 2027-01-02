// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { emptyRepository, git, isDesktop } from './services/git';

vi.mock('./services/git', async importOriginal => {
  const original = await importOriginal<typeof import('./services/git')>();
  return {
    ...original,
    isDesktop: vi.fn(() => false),
    git: { ...original.git, bootstrap: vi.fn(), changeCount: vi.fn(), stashes: vi.fn(), open: vi.fn(), openDirectory: vi.fn(), diff: vi.fn(), fetch: vi.fn() },
  };
});
vi.mock('./components/WindowControls', () => ({ WindowControls: () => null }));
vi.mock('./services/storage', async importOriginal => ({
  ...await importOriginal<typeof import('./services/storage')>(),
  appStorage: localStorage,
  readAiApiKey: () => '',
}));

const projects = Array.from({ length: 9 }, (_, index) => ({ name: `Project ${index + 1}`, path: `X:/Projects/project-${index + 1}` }));
let host: HTMLDivElement; let root: Root;
function button(label: string, scope: ParentNode = host) {
  const node = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(item => item.getAttribute('aria-label') === label || item.textContent === label);
  if (!node) throw new Error(`找不到按钮：${label}`);
  return node;
}
async function click(label: string) { await act(async () => button(label).click()); }
async function render(count = projects.length) {
  localStorage.setItem('esaygit.recent.v1', JSON.stringify(projects.slice(0, count)));
  await act(async () => root.render(<App onReady={() => {}} />));
}
function repoBar() { return host.querySelector<HTMLElement>('[aria-label="仓库列表"]')!; }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear();
  vi.mocked(git.stashes).mockResolvedValue([]);
  vi.mocked(git.diff).mockResolvedValue('');
  vi.mocked(git.open).mockImplementation(async path => ({ ...emptyRepository(), ...projects.find(project => project.path === path)!, branch: 'main' }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('侧栏菜单标题', () => {
  const tooltip = () => document.querySelector<HTMLElement>('.sidebar-tooltip[role="tooltip"]');

  it('悬停各菜单时只显示对应标题，点击后关闭并更新主题标题', async () => {
    await render(1);
    await click('打开仓库 Project 1');
    const sidebar = host.querySelector('.sidebar')!;
    const entries = [
      ['返回工作台', 'easygit · 返回工作台'],
      ['工作区变更', '工作区变更'],
      ['代码差异', '代码差异'],
      ['分支', '分支'],
      ['提交记录', '提交记录'],
      ['项目文件', '项目文件 · 最大化查看'],
      ['项目笔记', '项目笔记 · 记录当前项目的事项'],
      ['自定义布局', '自定义布局'],
      ['偏好设置', '偏好设置'],
    ];
    for (const [label, title] of entries) {
      const item = button(label, sidebar);
      await act(async () => item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      expect(tooltip()?.textContent).toBe(title);
      expect(item.hasAttribute('title')).toBe(false);
      await act(async () => item.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
      expect(tooltip()).toBeNull();
    }

    const theme = button('切换深色主题', sidebar);
    await act(async () => theme.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(tooltip()?.textContent).toBe('切换深色主题');
    await act(async () => theme.click());
    expect(tooltip()).toBeNull();
    await act(async () => theme.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(tooltip()?.textContent).toBe('切换浅色主题');
  });

  it('聚焦时在按钮右侧显示，按 Escape 或移开焦点后关闭', async () => {
    await render(0);
    const item = button('项目文件', host.querySelector('.sidebar')!);
    item.getBoundingClientRect = () => new DOMRect(20, 140, 42, 42);
    await act(async () => item.focus());
    expect(tooltip()?.textContent).toBe('项目文件 · 最大化查看');
    expect(parseFloat(tooltip()!.style.left)).toBeGreaterThan(item.getBoundingClientRect().right);
    expect(item.getAttribute('aria-describedby')).toBe(tooltip()?.id);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(tooltip()).toBeNull();

    await act(async () => item.blur());
    await act(async () => item.focus());
    expect(tooltip()).not.toBeNull();
    await act(async () => item.blur());
    expect(tooltip()).toBeNull();
  });
});

describe('顶部横向项目列表', () => {
  it('位于内容页上方而非左侧工具栏，并直接展示完整项目名称', async () => {
    await render(5);
    expect(host.querySelector('.sidebar [aria-label="仓库列表"]')).toBeNull();
    expect(repoBar().closest('.workspace-pane')).not.toBeNull();
    expect(repoBar().nextElementSibling).toBe(host.querySelector('.main-scroll'));
    const items = repoBar().querySelectorAll('.repository-item');
    expect(items).toHaveLength(5);
    expect(repoBar().textContent).toContain('Project 1');
    expect(repoBar().textContent).toContain('Project 5');
  });

  it('可横向切换全部项目，选中状态同步且保留超过 8 个项目记录', async () => {
    await render();
    expect(repoBar().querySelectorAll('.repository-item')).toHaveLength(9);
    await click('打开仓库 Project 9');
    expect(git.open).toHaveBeenCalledWith(projects[8].path);
    expect(button('打开仓库 Project 9').classList.contains('selected')).toBe(true);
    expect(button('打开仓库 Project 9').getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('[aria-label="当前项目与分支"]')?.textContent).toContain('Project 9');
    const saved = JSON.parse(localStorage.getItem('esaygit.recent.v1')!);
    expect(saved).toHaveLength(9);
    expect(saved).toEqual(expect.arrayContaining([projects[0], projects[8]]));
  });

  it('支持鼠标滚轮转换为横向滚动，且在溢出时提供左右微调按钮', async () => {
    await render();
    const scroller = repoBar().querySelector<HTMLDivElement>('.repository-list-scroll')!;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 900 });
    scroller.scrollLeft = 0;

    await act(async () => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(button('向左滚动仓库列表').disabled).toBe(true);
    expect(button('向右滚动仓库列表').disabled).toBe(false);

    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    await act(async () => {
      scroller.dispatchEvent(wheel);
    });
    expect(wheel.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(120);
    expect(button('向左滚动仓库列表').disabled).toBe(false);
  });

  async function renderScrollableProjects() {
    await render();
    const scroller = repoBar().querySelector<HTMLDivElement>('.repository-list-scroll')!;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 1200 });
    scroller.scrollLeft = 0;
    const entries = Array.from(repoBar().querySelectorAll<HTMLElement>('.repository-entry'));
    entries.forEach((entry, index) => {
      Object.defineProperty(entry, 'offsetLeft', { configurable: true, value: index * 120 });
      Object.defineProperty(entry, 'offsetWidth', { configurable: true, value: 112 });
    });
    return { scroller, entries };
  }

  async function scrollToProjectSix(scroller: HTMLDivElement) {
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 560, cancelable: true }));
    });
    expect(scroller.scrollLeft).toBe(560);
  }

  async function chooseGroupAction(entry: HTMLElement, action: string) {
    await act(async () => entry.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await act(async () => button(action, document.querySelector('[role="menu"]')!).click());
  }

  const projectSearch = () => repoBar().querySelector<HTMLInputElement>('input[aria-label="搜索全部项目"]')!;
  const projectOptions = () => Array.from(repoBar().querySelectorAll<HTMLElement>('.project-picker [role="gridcell"]'));
  const badge = (item: Element) => item.querySelector('.repository-change-count')?.textContent;

  function desktop() {
    vi.useFakeTimers();
    vi.mocked(isDesktop).mockReturnValue(true);
    vi.mocked(git.bootstrap).mockResolvedValue({ gitAvailable: true, gitVersion: 'git', error: null });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  }

  it('列表与切换菜单按路径显示改动数，部分暂存只计一次，干净或不可访问的项目不显示', async () => {
    desktop();
    const both = { path: 'both.ts', oldPath: null, indexStatus: 'M', worktreeStatus: 'M',
      staged: true, unstaged: true, untracked: false, conflicted: false };
    vi.mocked(git.open).mockResolvedValue({ ...emptyRepository(), ...projects[0], files: [
      both, { ...both, path: 'staged.ts', unstaged: false, worktreeStatus: ' ' },
      { ...both, path: 'edited.ts', staged: false, indexStatus: ' ' },
    ] });
    vi.mocked(git.changeCount).mockRejectedValueOnce(new Error('missing')).mockResolvedValueOnce(12).mockResolvedValue(0);
    await render(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(vi.mocked(git.changeCount).mock.calls).toEqual(projects.slice(1, 4).map(item => [item.path]));
    await click('切换项目');
    const tabs = Array.from(repoBar().querySelectorAll('.repository-item'));
    expect(tabs.map(badge)).toEqual(['3', undefined, '12', undefined]);
    expect(projectOptions().map(badge)).toEqual(tabs.map(badge));
    vi.mocked(git.open).mockResolvedValue({ ...emptyRepository(), ...projects[0] });
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true })); });
    expect(badge(tabs[0])).toBeUndefined();
    expect(badge(projectOptions()[0])).toBeUndefined();
    await act(async () => { window.dispatchEvent(new Event('blur')); await vi.advanceTimersByTimeAsync(60_000); });
    expect(git.changeCount).toHaveBeenCalledTimes(3);
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(500); });
    expect(repoBar().querySelector('.repository-change-count')).toBeNull();
  });

  it('切换后丢弃旧的后台计数，不覆盖当前项目快照', async () => {
    desktop();
    let finish!: (count: number) => void;
    vi.mocked(git.changeCount).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(git.changeCount).toHaveBeenCalledWith(projects[1].path);
    await click('打开仓库 Project 2');
    await act(async () => { finish(9); });
    expect(badge(button('打开仓库 Project 2'))).toBeUndefined();
  });

  async function searchProjects(value: string) {
    const input = projectSearch();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  async function pressSearchKey(key: string, isComposing = false) {
    await act(async () => projectSearch().dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true })));
  }

  it('展开 21 个项目，支持按名称、路径搜索及键盘选择，输入法确认不误切换', async () => {
    const extra = Array.from({ length: 12 }, (_, index) => ({ name: 'Client ' + index, path: 'D:\\Work\\client-' + index }));
    localStorage.setItem('esaygit.recent.v1', JSON.stringify([...projects, ...extra]));
    await act(async () => root.render(<App onReady={() => {}} />));
    await click('切换项目');
    expect(document.activeElement).toBe(projectSearch());
    expect(projectOptions()).toHaveLength(21);
    expect(repoBar().querySelectorAll('.project-picker [role="row"]')).toHaveLength(7);
    await searchProjects(' work/client-11 ');
    expect(projectOptions().map(item => item.title)).toEqual([extra[11].path]);
    await searchProjects('不存在');
    expect(repoBar().textContent).toContain('没有匹配的项目');
    await pressSearchKey('Enter');
    await searchProjects('PROJECT ');
    expect(projectOptions()).toHaveLength(9);
    await pressSearchKey('Enter', true);
    expect(git.open).not.toHaveBeenCalled();
    await pressSearchKey('ArrowDown');
    await pressSearchKey('Enter');
    expect(git.open).toHaveBeenCalledWith(projects[3].path);
    expect(projectSearch()).toBeNull();
    expect(button('打开仓库 Project 4').getAttribute('aria-current')).toBe('page');
  });

  it('下拉可跨组查找，取消不影响横向位置和分组，成功切换后展示目标项目', async () => {
    const { scroller, entries } = await renderScrollableProjects();
    await click('打开仓库 Project 1');
    await chooseGroupAction(entries[5], '公司');
    await scrollToProjectSix(scroller);
    await click('切换项目');
    expect(projectOptions().map(item => item.title).slice(0, 2)).toEqual([projects[5].path, projects[0].path]);
    expect(projectOptions()[1].getAttribute('aria-current')).toBe('page');
    expect(projectOptions()[1].getAttribute('aria-selected')).toBe('true');
    await searchProjects('公司');
    expect(projectOptions().map(item => item.title)).toEqual([projects[5].path]);
    await pressSearchKey('Escape');
    expect(document.activeElement).toBe(button('切换项目'));
    expect(scroller.scrollLeft).toBe(560);

    await click('筛选项目分组');
    const company = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.startsWith('公司'))!;
    await act(async () => company.click());
    await click('切换项目');
    expect(projectSearch().value).toBe('');
    expect(projectOptions()).toHaveLength(9);
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(projectSearch()).toBeNull();
    expect(repoBar().querySelectorAll('.repository-entry')).toHaveLength(1);
    await click('切换项目');
    await searchProjects('Project 9');
    await act(async () => projectOptions()[0].click());
    expect(repoBar().querySelectorAll('.repository-entry')).toHaveLength(9);
    expect(button('打开仓库 Project 9').getAttribute('aria-current')).toBe('page');
  });

  it('按分组独立换行，方向键跨组选择，搜索时隐藏空组', async () => {
    const { entries } = await renderScrollableProjects();
    await chooseGroupAction(entries[5], '公司');
    await chooseGroupAction(entries[3], '个人');
    await chooseGroupAction(entries[7], '个人');
    await click('切换项目');
    const headings = () => Array.from(repoBar().querySelectorAll('.project-picker-heading'), node => node.textContent);
    expect(headings()).toEqual(['个人', '公司', '未分组']);
    expect(projectOptions().slice(0, 3).map(item => item.title)).toEqual([projects[3].path, projects[7].path, projects[5].path]);
    await pressSearchKey('ArrowRight');
    await pressSearchKey('ArrowDown');
    expect(projectOptions()[2].getAttribute('aria-selected')).toBe('true');
    await searchProjects('公司');
    expect(headings()).toEqual(['公司']);
  });

  it('从项目栏和切换面板打开右键项目所在位置，不切换当前仓库', async () => {
    const { entries } = await renderScrollableProjects();
    await click('打开仓库 Project 1');
    vi.mocked(git.open).mockClear();
    await chooseGroupAction(entries[2], '打开项目所在位置');
    await click('切换项目');
    await chooseGroupAction(projectOptions()[5], '打开项目所在位置');
    expect(vi.mocked(git.openDirectory).mock.calls).toEqual([[projects[2].path], [projects[5].path]]);
    expect(git.open).not.toHaveBeenCalled();
    expect(button('打开仓库 Project 1').getAttribute('aria-current')).toBe('page');
  });

  it('在切换面板右键连续分组、置顶时保留搜索、滚动和焦点，不打开仓库', async () => {
    await render();
    await click('切换项目');
    await searchProjects('Project');
    const grid = repoBar().querySelector<HTMLElement>('.project-picker-grid')!;
    grid.scrollTop = 54;
    const target = () => projectOptions().find(item => item.title === projects[5].path)!;
    for (const action of ['公司', '移出分组', '置顶项目', '取消置顶']) {
      await act(async () => target().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
      const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="仓库操作 Project 6"]');
      expect(menu).not.toBeNull();
      const option = button(action, menu!);
      await act(async () => option.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      await act(async () => { option.focus(); option.click(); });
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(projectSearch().value).toBe('Project');
      expect(document.activeElement).toBe(projectSearch());
      expect(grid.scrollTop).toBe(54);
      expect(target().closest('[role="rowgroup"]')?.getAttribute('aria-label')).toBe(action === '公司' ? '公司' : '未分组');
      expect(projectOptions()[0] === target()).toBe(action === '公司' || action === '置顶项目');
    }
    expect(git.open).not.toHaveBeenCalled();
  });

  it('切换面板的右键菜单可单独关闭，移除工作区仍需确认', async () => {
    await render();
    await click('切换项目');
    await act(async () => projectOptions()[2].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(projectSearch());
    await chooseGroupAction(projectOptions()[2], '移除工作区');
    expect(projectSearch()).toBeNull();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="移除工作区"]')!;
    expect(dialog.textContent).toContain(projects[2].path);
    await act(async () => button('取消', dialog).click());
    expect(repoBar().querySelectorAll('.repository-entry')).toHaveLength(9);
    expect(git.open).not.toHaveBeenCalled();
  });

  it('给其他项目分组、换组或移出分组时保留横向滚动位置', async () => {
    const { scroller, entries } = await renderScrollableProjects();
    await click('打开仓库 Project 1');
    await scrollToProjectSix(scroller);

    for (const [action, groupId] of [['公司', 'company'], ['个人', 'personal'], ['移出分组', undefined]] as const) {
      await chooseGroupAction(entries[5], action);
      expect(entries[5].dataset.groupId).toBe(groupId);
      expect(scroller.scrollLeft).toBe(560);
      expect(entries[0].classList.contains('selected')).toBe(true);
    }
  });

  it('未分组列表因分组缩短时保留位置，视口变窄时仍显示当前项目', async () => {
    let resizeList!: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(target: Element) {
        if (target.matches('.repository-list')) resizeList = this.callback;
      }
      disconnect() {}
    });
    const { scroller, entries } = await renderScrollableProjects();
    await click('打开仓库 Project 1');
    await click('筛选项目分组');
    const ungrouped = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.startsWith('未分组'))!;
    await act(async () => ungrouped.click());
    await scrollToProjectSix(scroller);

    await chooseGroupAction(entries[5], '公司');
    expect(entries[5].isConnected).toBe(false);
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 960 });
    await act(async () => resizeList());
    expect(scroller.scrollLeft).toBe(560);

    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 240 });
    await act(async () => resizeList());
    expect(scroller.scrollLeft).toBe(0);
  });

  it('选中超出可视区域的项目时自动将其完整滚入可视区域', async () => {
    const { scroller, entries } = await renderScrollableProjects();

    await click('打开仓库 Project 9');
    expect(entries[8].classList.contains('selected')).toBe(true);
    expect(scroller.scrollLeft).toBeGreaterThanOrEqual(8 * 120 + 112 - 300);

    await click('打开仓库 Project 1');
    expect(entries[0].classList.contains('selected')).toBe(true);
    expect(scroller.scrollLeft).toBe(0);
  });

  it('冷切换期间允许改点其他项目抢占并忽略旧请求，重复点击同一项目不重复加载', async () => {
    let finishFirst!: (value: ReturnType<typeof emptyRepository>) => void;
    let finishSecond!: (value: ReturnType<typeof emptyRepository>) => void;
    vi.mocked(git.open)
      .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { finishSecond = resolve; }));
    await render();
    await click('打开仓库 Project 1');
    // 冷切换期间不锁死项目栏，重复点击同一项目复用进行中的请求
    expect(button('打开仓库 Project 2').disabled).toBe(false);
    expect(button('切换项目').disabled).toBe(false);
    await click('打开仓库 Project 1');
    expect(git.open).toHaveBeenCalledTimes(1);

    // 改点 Project 2 立即抢占切换，Project 1 迟到返回不会覆盖当前项目
    await click('打开仓库 Project 2');
    expect(git.open).toHaveBeenCalledTimes(2);
    await act(async () => finishSecond({ ...emptyRepository(), ...projects[1], branch: 'main' }));
    expect(button('打开仓库 Project 2').classList.contains('selected')).toBe(true);
    await act(async () => finishFirst({ ...emptyRepository(), ...projects[0], branch: 'main' }));
    expect(button('打开仓库 Project 2').classList.contains('selected')).toBe(true);
  });

  it('支持右键置顶与分组筛选，置顶项目排在最前并持久化', async () => {
    await render(4);
    const entry4 = repoBar().querySelector<HTMLElement>(`[data-repository-path="${projects[3].path}"]`)!;
    await act(async () => entry4.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 40 })));
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.textContent).toContain('置顶项目');
    await act(async () => button('置顶项目', menu).click());

    const namesAfterPin = Array.from(repoBar().querySelectorAll('.repository-item-name')).map(node => node.textContent);
    expect(namesAfterPin[0]).toBe('Project 4');
    expect(repoBar().querySelector('.repository-pin-divider')).not.toBeNull();

    // 右键将 Project 4 移入「公司」，Project 2 移入「个人」
    const pinnedEntry4 = repoBar().querySelector<HTMLElement>(`[data-repository-path="${projects[3].path}"]`)!;
    await act(async () => pinnedEntry4.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 40 })));
    await act(async () => button('公司', document.querySelector('[role="menu"]')!).click());

    const entry2 = repoBar().querySelector<HTMLElement>(`[data-repository-path="${projects[1].path}"]`)!;
    await act(async () => entry2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 40 })));
    await act(async () => button('个人', document.querySelector('[role="menu"]')!).click());

    // 切换顶部筛选到「公司」只展示 Project 4
    await click('筛选项目分组');
    const companyOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.startsWith('公司'))!;
    await act(async () => companyOption.click());
    expect(Array.from(repoBar().querySelectorAll('.repository-item-name')).map(node => node.textContent)).toEqual(['Project 4']);

    // 切换顶部筛选到「已置顶」只展示 Project 4
    await click('筛选项目分组');
    const pinnedOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.startsWith('已置顶'))!;
    await act(async () => pinnedOption.click());
    expect(Array.from(repoBar().querySelectorAll('.repository-item-name')).map(node => node.textContent)).toEqual(['Project 4']);

    // 打开仓库弹窗中同步显示分组标签与置顶标识
    await click('打开本地仓库');
    const openDialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(openDialog.textContent).toContain('公司');
    expect(openDialog.textContent).toContain('个人');
    expect(openDialog.querySelector('[aria-label="已置顶"]')).not.toBeNull();
  });

  it('支持通过管理分组弹窗新建、重命名和删除分组，删除后自动回到全部视图', async () => {
    await render(3);
    await click('筛选项目分组');
    const manageOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === '管理分组…')!;
    await act(async () => manageOption.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-label')).toBe('管理项目分组');
    const input = dialog.querySelector<HTMLInputElement>('#new-workspace-group')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '开源');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('添加分组', dialog).click());
    expect(dialog.textContent).toContain('开源');

    await act(async () => button('完成', dialog).click());
    await click('筛选项目分组');
    const ossOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.startsWith('开源'))!;
    await act(async () => ossOption.click());
    expect(repoBar().textContent).toContain('「开源」暂无项目');

    // 删除当前正在筛选的「开源」分组，应自动切回「全部」展示所有项目
    await click('筛选项目分组');
    const manageAgain = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === '管理分组…')!;
    await act(async () => manageAgain.click());
    await act(async () => button('删除分组 开源', host.querySelector('[role="dialog"]')!).click());
    await act(async () => button('完成', host.querySelector('[role="dialog"]')!).click());
    expect(repoBar().querySelectorAll('.repository-item')).toHaveLength(3);
  });
});
