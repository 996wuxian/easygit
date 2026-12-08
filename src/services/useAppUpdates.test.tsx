// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutDialog } from '../components/AboutDialog';
import { AUTO_RECHECK_INTERVAL_MS, BACKGROUND_CHECK_INTERVAL_MS, useAppUpdates } from './useAppUpdates';
import { updatesApi, type DownloadProgress, type UpdateInfo } from './updates';
import { APP_AUTHOR, APP_DOWNLOAD_URL, APP_REPOSITORY_URL, APP_VERSION } from './appInfo';
import { invokeCommand, isDesktop } from './git';
import { confirmPendingChanges, hasPendingChanges } from './pendingChanges';
import { flushStorage } from './storage';

vi.mock('./git', async original => ({ ...await original<typeof import('./git')>(), isDesktop: vi.fn(), invokeCommand: vi.fn() }));
vi.mock('./updates', async original => ({ ...await original<typeof import('./updates')>(), updatesApi: { check: vi.fn(), download: vi.fn(), install: vi.fn(), openLink: vi.fn() } }));
vi.mock('./pendingChanges', () => ({ hasPendingChanges: vi.fn(), confirmPendingChanges: vi.fn() }));
vi.mock('./storage', () => ({ flushStorage: vi.fn() }));
const events = vi.hoisted(() => ({ progress: undefined as undefined | ((event: { payload: DownloadProgress }) => void), stop: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async (_event: string, callback: (event: { payload: DownloadProgress }) => void) => { events.progress = callback; return events.stop; }) }));

const latest: UpdateInfo = {
  currentVersion: APP_VERSION,
  latestVersion: '0.2.8',
  hasUpdate: true,
  releaseUrl: `${APP_DOWNLOAD_URL}/tag/v0.2.8`,
  publishedAt: null,
  notes: null,
  canInstall: true,
};

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function Harness() {
  const updates = useAppUpdates();
  const [open, setOpen] = useState(true);
  return <><button onClick={() => setOpen(true)}>关于</button>{open && <AboutDialog updates={updates} onClose={() => setOpen(false)} />}</>;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(isDesktop).mockReturnValue(false);
  vi.mocked(invokeCommand).mockResolvedValue(undefined);
  vi.mocked(updatesApi.check).mockResolvedValue(latest);
  vi.mocked(updatesApi.download).mockResolvedValue(latest);
  vi.mocked(updatesApi.install).mockResolvedValue(undefined);
  vi.mocked(hasPendingChanges).mockReturnValue(false);
  vi.mocked(confirmPendingChanges).mockResolvedValue(true);
  vi.mocked(flushStorage).mockResolvedValue(undefined);
  events.progress = undefined;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function click(text: string) {
  const button = Array.from(host.querySelectorAll('button')).find(node => node.textContent === text || node.getAttribute('aria-label') === text);
  if (!button) throw new Error(`Missing button: ${text}`);
  await act(async () => button.click());
}

async function render() {
  await act(async () => root.render(<Harness />));
}

describe('关于和更新流程', () => {
  it('显示真实作者、仓库、下载地址和统一版本，浏览器预览不自动联网', async () => {
    await render();
    expect(host.textContent).toContain(APP_AUTHOR);
    expect(host.textContent).toContain(`v${APP_VERSION}`);
    expect(host.textContent).toContain(APP_REPOSITORY_URL);
    expect(host.textContent).toContain(APP_DOWNLOAD_URL);
    expect(updatesApi.check).not.toHaveBeenCalled();
    await click(APP_REPOSITORY_URL);
    expect(updatesApi.openLink).toHaveBeenCalledWith(APP_REPOSITORY_URL);
    await click('检查更新');
    expect(host.textContent).toContain('发现新版本 v0.2.8');
  });

  it('启动检查一次，下载进度在关闭重开弹窗后保留，完成后自动落盘并触发安装', async () => {
    vi.mocked(isDesktop).mockReturnValue(true);
    const download = pending<UpdateInfo>();
    const install = pending<void>();
    vi.mocked(updatesApi.download).mockReturnValue(download.promise);
    vi.mocked(updatesApi.install).mockReturnValue(install.promise);

    await render();
    expect(updatesApi.check).toHaveBeenCalledTimes(1);
    await click('立即更新');
    await click('关闭对话框');
    await act(async () => events.progress?.({ payload: { downloadedBytes: 5242880, totalBytes: 10485760 } }));
    await click('关于');
    expect(host.querySelector('progress')?.value).toBe(50);

    await click('关闭对话框');
    await act(async () => download.resolve(latest));
    await click('关于');
    expect(flushStorage).toHaveBeenCalledOnce();
    expect(updatesApi.install).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('正在启动安装程序');

    await act(async () => install.resolve());
    expect(updatesApi.check).toHaveBeenCalledOnce();
    expect(updatesApi.download).toHaveBeenCalledOnce();
  });

  it('下载完成时若有未保存更改且取消确认，则保留就绪状态，再次点击直接安装不重下', async () => {
    vi.mocked(isDesktop).mockReturnValue(true);
    vi.mocked(hasPendingChanges).mockReturnValue(true);
    vi.mocked(confirmPendingChanges).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await render();
    await click('立即更新');
    expect(invokeCommand).toHaveBeenCalledWith('show_main_window');
    expect(updatesApi.download).toHaveBeenCalledTimes(1);
    expect(updatesApi.install).not.toHaveBeenCalled();
    expect(host.textContent).toContain('更新包已就绪');
    expect(host.textContent).toContain('立即安装并重启');

    await click('立即安装并重启');
    expect(updatesApi.download).toHaveBeenCalledTimes(1);
    expect(flushStorage).toHaveBeenCalledOnce();
    expect(updatesApi.install).toHaveBeenCalledTimes(1);
  });

  it('检查、下载及安装失败均可重试，且安装失败重试时不重复下载', async () => {
    vi.mocked(updatesApi.check).mockRejectedValueOnce('GitHub 暂时限制了更新检查');
    vi.mocked(updatesApi.download).mockRejectedValueOnce('更新包签名校验失败');
    vi.mocked(updatesApi.install).mockRejectedValueOnce('自动安装未能完成');

    await render();
    await click('检查更新');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('GitHub');
    expect(host.textContent).not.toContain('当前已是最新版本');

    await click('检查更新');
    await click('立即更新');
    expect(host.textContent).toContain('更新包签名校验失败');
    expect(host.textContent).toContain('重试更新');

    await click('重试更新');
    expect(updatesApi.download).toHaveBeenCalledTimes(2);
    expect(updatesApi.install).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('自动安装未能完成');
    expect(host.textContent).toContain('重试安装');

    await click('重试安装');
    expect(updatesApi.download).toHaveBeenCalledTimes(2);
    expect(updatesApi.install).toHaveBeenCalledTimes(2);
  });

  it('已是最新版本或无自动更新包时提供正确的手动下载入口', async () => {
    vi.mocked(updatesApi.check).mockResolvedValueOnce({ ...latest, hasUpdate: false, latestVersion: APP_VERSION, canInstall: false });
    await render();
    await click('检查更新');
    expect(host.textContent).toContain('当前已是最新版本');
    expect(host.textContent).not.toContain('立即更新');

    vi.mocked(updatesApi.check).mockResolvedValueOnce({ ...latest, canInstall: false });
    await click('检查更新');
    expect(host.textContent).toContain('暂无适合当前系统的自动更新包');
    await click('前往 GitHub 下载');
    expect(updatesApi.openLink).toHaveBeenCalledWith(latest.releaseUrl);
    expect(updatesApi.download).not.toHaveBeenCalled();
  });

  it('距离上次检查超过阈值后重开弹窗自动重检，并在新版发布时刷新就绪状态', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T08:40:00Z'));
    vi.mocked(isDesktop).mockReturnValue(true);
    vi.mocked(confirmPendingChanges).mockResolvedValue(false);
    const v028: UpdateInfo = { ...latest, latestVersion: '0.2.8', releaseUrl: `${APP_DOWNLOAD_URL}/tag/v0.2.8` };
    const v029: UpdateInfo = { ...latest, latestVersion: '0.2.9', releaseUrl: `${APP_DOWNLOAD_URL}/tag/v0.2.9` };
    vi.mocked(updatesApi.check)
      .mockResolvedValueOnce(v028)
      .mockResolvedValueOnce(v028)
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(v029);
    vi.mocked(updatesApi.download).mockResolvedValueOnce(v028);

    await render();
    expect(updatesApi.check).toHaveBeenCalledTimes(1);
    await click('立即更新');
    expect(host.textContent).toContain('更新包已就绪');

    // 未超过阈值时重开弹窗不重检
    await click('关闭对话框');
    vi.advanceTimersByTime(AUTO_RECHECK_INTERVAL_MS - 1000);
    await click('关于');
    expect(updatesApi.check).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('更新包已就绪');

    // 超过阈值重开弹窗：同版本保留就绪状态
    await click('关闭对话框');
    vi.advanceTimersByTime(2000);
    await click('关于');
    expect(updatesApi.check).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('更新包已就绪');

    // 超过阈值重开弹窗：自动重检网络失败时保留就绪状态且不覆写为报错
    await click('关闭对话框');
    vi.advanceTimersByTime(AUTO_RECHECK_INTERVAL_MS);
    await click('关于');
    expect(updatesApi.check).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('更新包已就绪');
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // 超过阈值重开弹窗：线上发布新版本 v0.2.9，清掉旧就绪态并提示更新新版
    await click('关闭对话框');
    vi.advanceTimersByTime(AUTO_RECHECK_INTERVAL_MS);
    await click('关于');
    expect(updatesApi.check).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain('发现新版本 v0.2.9');
    expect(host.textContent).not.toContain('更新包已就绪');
    expect(host.textContent).toContain('立即更新');
  });

  it('下载进行中重开弹窗不会触发自动重检，常驻运行会按长周期后台检查', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T08:40:00Z'));
    vi.mocked(isDesktop).mockReturnValue(true);
    vi.mocked(confirmPendingChanges).mockResolvedValue(false);
    const v028: UpdateInfo = { ...latest, latestVersion: '0.2.8', releaseUrl: `${APP_DOWNLOAD_URL}/tag/v0.2.8` };
    const v029: UpdateInfo = { ...latest, latestVersion: '0.2.9', releaseUrl: `${APP_DOWNLOAD_URL}/tag/v0.2.9` };
    const download = pending<UpdateInfo>();
    vi.mocked(updatesApi.check).mockResolvedValueOnce(v028).mockResolvedValueOnce(v029);
    vi.mocked(updatesApi.download).mockReturnValue(download.promise);

    await render();
    expect(updatesApi.check).toHaveBeenCalledTimes(1);
    await click('立即更新');
    await click('关闭对话框');

    // 下载中即使超过 5 分钟重开弹窗，也不触发自动重检
    vi.advanceTimersByTime(AUTO_RECHECK_INTERVAL_MS + 1000);
    await click('关于');
    expect(updatesApi.check).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('正在下载并校验更新包');

    // 下载完成并关闭弹窗后，等待后台长周期触发自动检查，随后立即打开弹窗不会重复检查
    await click('关闭对话框');
    await act(async () => download.resolve(v028));
    await act(async () => { await vi.advanceTimersByTimeAsync(BACKGROUND_CHECK_INTERVAL_MS - (AUTO_RECHECK_INTERVAL_MS + 1000)); });
    expect(updatesApi.check).toHaveBeenCalledTimes(2);
    await click('关于');
    expect(updatesApi.check).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('发现新版本 v0.2.9');
  });
});
