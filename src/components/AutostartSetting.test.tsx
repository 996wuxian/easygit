// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { AutostartSetting } from './AutostartSetting';
import { getAutostartEnabled, setAutostartEnabled } from '../services/autostart';
import { git, isDesktop } from '../services/git';

vi.mock('../services/autostart', () => ({
  getAutostartEnabled: vi.fn(),
  setAutostartEnabled: vi.fn(),
}));

vi.mock('../services/git', async importOriginal => {
  const original = await importOriginal<typeof import('../services/git')>();
  return {
    ...original,
    isDesktop: vi.fn(() => true),
    git: {
      ...original.git,
      bootstrap: vi.fn(),
      changeCount: vi.fn(),
      stashes: vi.fn(),
      open: vi.fn(),
      diff: vi.fn(),
      fetch: vi.fn(),
    },
  };
});

vi.mock('./WindowControls', () => ({ WindowControls: () => null }));
vi.mock('../services/storage', async importOriginal => ({
  ...await importOriginal<typeof import('../services/storage')>(),
  appStorage: localStorage,
  readAiApiKey: () => '',
  saveAiApiKey: vi.fn(() => Promise.resolve()),
}));
vi.mock('../services/useAppUpdates', () => ({
  useAppUpdates: () => ({
    status: 'idle',
    info: null,
    readyVersion: null,
    progress: null,
    error: null,
    check: vi.fn(),
    checkIfStale: vi.fn(),
    install: vi.fn(),
    openLink: vi.fn(),
  }),
}));

let host: HTMLDivElement;
let root: Root;

function switchButton(scope: ParentNode = host): HTMLButtonElement {
  const button = scope.querySelector<HTMLButtonElement>('button[role="switch"]');
  if (!button) throw new Error('找不到开机自启开关');
  return button;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  vi.mocked(isDesktop).mockReturnValue(true);
  vi.mocked(git.bootstrap).mockResolvedValue({ gitAvailable: true, gitVersion: 'git version 2.47.0', error: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('开机自启开关', () => {
  it('读取当前系统状态并支持开启与关闭，写入期间防重入', async () => {
    const notify = vi.fn();
    let resolveLoad!: (value: boolean) => void;
    let resolveEnable!: (value: boolean) => void;
    vi.mocked(getAutostartEnabled).mockReturnValue(new Promise<boolean>(resolve => { resolveLoad = resolve; }));
    vi.mocked(setAutostartEnabled)
      .mockReturnValueOnce(new Promise<boolean>(resolve => { resolveEnable = resolve; }))
      .mockResolvedValueOnce(false);

    await act(async () => root.render(<AutostartSetting notify={notify} />));
    expect(switchButton().disabled).toBe(true);
    expect(switchButton().getAttribute('aria-checked')).toBe('false');
    expect(host.textContent).toContain('正在读取系统启动项状态…');

    await act(async () => { resolveLoad(false); });
    expect(switchButton().disabled).toBe(false);
    expect(switchButton().getAttribute('aria-checked')).toBe('false');

    await act(async () => { switchButton().click(); });
    expect(setAutostartEnabled).toHaveBeenCalledTimes(1);
    expect(setAutostartEnabled).toHaveBeenCalledWith(true);
    expect(switchButton().disabled).toBe(true);

    // 写入期间重复点击不会再次提交
    await act(async () => { switchButton().click(); });
    expect(setAutostartEnabled).toHaveBeenCalledTimes(1);

    await act(async () => { resolveEnable(true); });
    expect(switchButton().disabled).toBe(false);
    expect(switchButton().getAttribute('aria-checked')).toBe('true');
    expect(notify).toHaveBeenLastCalledWith('已开启开机自启');

    await act(async () => { switchButton().click(); });
    expect(setAutostartEnabled).toHaveBeenLastCalledWith(false);
    expect(switchButton().getAttribute('aria-checked')).toBe('false');
    expect(notify).toHaveBeenLastCalledWith('已关闭开机自启');
  });

  it('保存失败时保留原状态并提示错误，未生效时反映系统真实状态', async () => {
    const notify = vi.fn();
    vi.mocked(getAutostartEnabled).mockResolvedValue(true);
    vi.mocked(setAutostartEnabled)
      .mockRejectedValueOnce(new Error('拒绝访问'))
      .mockResolvedValueOnce(true);

    await act(async () => root.render(<AutostartSetting notify={notify} />));
    expect(switchButton().getAttribute('aria-checked')).toBe('true');

    await act(async () => { switchButton().click(); });
    expect(switchButton().getAttribute('aria-checked')).toBe('true');
    expect(switchButton().disabled).toBe(false);
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('拒绝访问'), true);

    await act(async () => { switchButton().click(); });
    expect(switchButton().getAttribute('aria-checked')).toBe('true');
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('未生效'), true);
  });

  it('读取失败时展示错误并禁用开关', async () => {
    const notify = vi.fn();
    vi.mocked(getAutostartEnabled).mockRejectedValue(new Error('注册表不可读'));

    await act(async () => root.render(<AutostartSetting notify={notify} />));
    expect(switchButton().disabled).toBe(true);
    expect(host.textContent).toContain('无法读取系统启动项状态');
    expect(host.textContent).toContain('注册表不可读');
  });

  it('非桌面模式不调用原生命令且禁用开关', async () => {
    const notify = vi.fn();
    vi.mocked(isDesktop).mockReturnValue(false);

    await act(async () => root.render(<AutostartSetting notify={notify} />));
    expect(getAutostartEnabled).not.toHaveBeenCalled();
    expect(switchButton().disabled).toBe(true);
    expect(host.textContent).toContain('仅在 easygit 桌面版中可用');
  });

  it('在偏好设置弹窗中渲染并可切换开机自启', async () => {
    vi.mocked(getAutostartEnabled).mockResolvedValue(false);
    vi.mocked(setAutostartEnabled).mockResolvedValue(true);

    await act(async () => root.render(<App onReady={() => {}} />));
    const settingsButton = host.querySelector<HTMLButtonElement>('button[aria-label="偏好设置"]');
    if (!settingsButton) throw new Error('找不到偏好设置按钮');
    await act(async () => { settingsButton.click(); });

    const dialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="偏好设置"]');
    expect(dialog).not.toBeNull();
    const toggle = switchButton(dialog!);
    expect(toggle.textContent).toContain('开机自启');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    await act(async () => { toggle.click(); });
    expect(setAutostartEnabled).toHaveBeenCalledWith(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });
});
