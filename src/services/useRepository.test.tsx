// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRepository, git, type RepositorySnapshot } from './git';
import { useRepository } from './useRepository';
import { project, type ProjectText } from './project';
import { registerPendingChangesGuard } from './pendingChanges';

const initial = { ...emptyRepository(), name: 'Alpha', path: 'X:/Projects/Alpha', branch: 'main' };
const ready = () => {};
let repository: ReturnType<typeof useRepository>;
let host: HTMLDivElement;
let root: Root;
function Harness() { repository = useRepository(ready); return null; }
function deferred<T = RepositorySnapshot>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  vi.spyOn(git, 'open').mockResolvedValue(initial);
  vi.spyOn(git, 'fetch').mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
  await act(async () => { await repository.open(initial.path); });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('文件编辑与仓库操作协调', () => {
  const text: ProjectText = { content: 'saved\n', revision: 'saved-version', bom: false, lineEnding: 'lf', reason: null };

  it('删除先经过未保存确认，取消后不调用磁盘操作', async () => {
    const deletion = vi.spyOn(project, 'deleteEntry').mockResolvedValue({ snapshot: initial, refreshError: null });
    const unregister = registerPendingChangesGuard(async () => false);
    try {
      await act(async () => { expect(await repository.deleteProjectEntry('notes.txt', false)).toBe(false); });
      expect(deletion).not.toHaveBeenCalled();
    } finally { unregister(); }
    await act(async () => { expect(await repository.deleteProjectEntry('notes.txt', false)).toBe(true); });
    expect(deletion).toHaveBeenCalledWith(initial.path, 'notes.txt', false);
    expect(repository.notices.at(-1)?.message).toBe('已删除 notes.txt');
  });

  it('删除成功但 Git 刷新失败时仍报告已删除，失败时释放操作锁', async () => {
    vi.spyOn(project, 'deleteEntry').mockResolvedValueOnce({ snapshot: null, refreshError: 'Git unavailable' })
      .mockRejectedValueOnce(new Error('文件正在使用'));
    await act(async () => { expect(await repository.deleteProjectEntry('folder', true)).toBe(true); });
    expect(repository.notices.at(-1)?.message).toContain('已删除 folder');
    expect(repository.notices.at(-1)?.message).toContain('Git 状态刷新失败');
    await act(async () => { expect(await repository.deleteProjectEntry('folder', true)).toBe(false); });
    expect(repository.busy).toBe(false);
    expect(repository.activeOperation).toBeNull();
  });

  it('取消未保存确认时不打开项目、不切换分支', async () => {
    const unregister = registerPendingChangesGuard(async () => false);
    const checkout = vi.spyOn(git, 'checkout');
    const openCount = vi.mocked(git.open).mock.calls.length;
    try {
      await act(async () => {
        expect(await repository.open('X:/Projects/Other')).toBe(false);
        expect(await repository.checkout('other')).toBe(false);
      });
      expect(git.open).toHaveBeenCalledTimes(openCount);
      expect(checkout).not.toHaveBeenCalled();
      expect(repository.snapshot.path).toBe(initial.path);
    } finally { unregister(); }
  });

  it('保存文件更新工作区，并且不再次触发未保存确认', async () => {
    const updated = { ...initial, revision: 'saved' };
    const guard = vi.fn(async () => false);
    const unregister = registerPendingChangesGuard(guard);
    vi.spyOn(project, 'saveFile').mockResolvedValue({ file: text, snapshot: updated, refreshError: null });
    try {
      await act(async () => { expect(await repository.saveFile(initial.path, 'clean.ts', 'original', 'saved\n')).toEqual(text); });
      expect(project.saveFile).toHaveBeenCalledWith(initial.path, 'clean.ts', 'original', 'saved\n');
      expect(guard).not.toHaveBeenCalled();
      expect(repository.snapshot).toBe(updated);
      expect(repository.busy).toBe(false);
    } finally { unregister(); }
  });

  it('磁盘保存成功但刷新失败时仍返回已保存版本，失败后释放操作锁', async () => {
    vi.spyOn(project, 'saveFile').mockResolvedValueOnce({ file: text, snapshot: null, refreshError: 'Git unavailable' })
      .mockRejectedValueOnce(new Error('external change'));
    await act(async () => { expect(await repository.saveFile(initial.path, 'clean.ts', 'original', 'saved\n')).toEqual(text); });
    expect(repository.notices.at(-1)?.message).toContain('文件已保存');
    expect(repository.snapshot).toEqual(initial);
    await act(async () => { await expect(repository.saveFile(initial.path, 'clean.ts', 'saved-version', 'next')).rejects.toThrow('external change'); });
    expect(repository.busy).toBe(false);
    await act(async () => { expect(await repository.saveFile('X:/Projects/Other', 'clean.ts', 'original', 'saved')).toBeNull(); });
    expect(project.saveFile).toHaveBeenCalledTimes(2);
  });
});

describe('仓库操作进度', () => {
  it('嵌套仓库阻止全部暂存时显示中文，原始错误留在操作记录，失败后可重试', async () => {
    const raw = "error: 'sites/easygit-launch/' does not have a commit checked out\nfatal: adding files failed";
    vi.spyOn(git, 'stage').mockRejectedValueOnce(new Error(raw)).mockResolvedValue(initial);
    await act(async () => { expect(await repository.stage(['src/App.tsx', 'sites/easygit-launch/'])).toBe(false); });
    expect(repository.notices.at(-1)?.message).toContain('嵌套的 Git 仓库');
    expect(repository.notices.at(-1)?.message).not.toContain('adding files failed');
    expect(repository.activities[0]?.details).toBe(raw);
    expect(repository.snapshot).toEqual(initial);
    expect(repository.busy).toBe(false);
    expect(repository.activeOperation).toBeNull();
    await act(async () => { expect(await repository.stage(['src/App.tsx'])).toBe(true); });
  });

  it('显示具体操作，串行操作不会覆盖状态，成功和失败后都清理', async () => {
    const staging = deferred();
    vi.spyOn(git, 'stage').mockReturnValue(staging.promise);
    vi.spyOn(git, 'commit').mockResolvedValue(initial);
    let result!: Promise<boolean>;
    await act(async () => { result = repository.stage(['a.ts', 'b.ts']); });
    expect(repository.activeOperation).toEqual({ kind: 'stage', label: '正在暂存 2 个文件…' });
    await act(async () => { expect(await repository.commit('blocked')).toBe(false); });
    expect(repository.activeOperation?.kind).toBe('stage');
    await act(async () => { staging.resolve(initial); await result; });
    expect(repository.activeOperation).toBeNull();
    const pushing = deferred(); vi.spyOn(git, 'push').mockReturnValue(pushing.promise);
    await act(async () => { result = repository.push(); });
    expect(repository.activeOperation?.kind).toBe('push');
    await act(async () => { pushing.reject(new Error('network unavailable')); await result; });
    expect(repository.busy).toBe(false); expect(repository.activeOperation).toBeNull();
  });
});

describe('切换分支错误提示', () => {
  it.each([false, true])('本地修改阻止切换时显示中文并保留当前分支（远程：%s）', async remote => {
    const raw = 'error: Your local changes to the following files would be overwritten by checkout:\n\tpackage-lock.json\nPlease commit your changes or stash them before you switch branches.\nAborting';
    vi.spyOn(git, 'checkout').mockRejectedValue(new Error(raw));
    await act(async () => { expect(await repository.checkout(remote ? 'origin/other' : 'other', remote)).toBe(false); });
    const notice = repository.notices.at(-1);
    expect(notice?.error).toBe(true);
    expect(notice?.message).toContain('切换分支失败');
    expect(notice?.message).toContain('package-lock.json');
    expect(notice?.message).not.toContain('Your local changes');
    expect(repository.snapshot.branch).toBe('main');
    expect(repository.busy).toBe(false);
  });
});

describe('仓库刷新协调', () => {
  it('未变化的静默刷新保留快照，版本变化后发布新快照', async () => {
    const first = { ...initial, revision: 'one' };
    vi.mocked(git.open).mockResolvedValue(first);
    await act(async () => { await repository.refresh(); });
    vi.mocked(git.open).mockResolvedValue({ ...first });
    await act(async () => { expect(await repository.refresh(true)).toBe(true); });
    expect(repository.snapshot).toBe(first);
    const changed = { ...first, revision: 'two' };
    vi.mocked(git.open).mockResolvedValue(changed);
    await act(async () => { await repository.refresh(true); });
    expect(repository.snapshot).toBe(changed);
  });

  it('手动刷新加入静默读取时，即使版本未变也强制重新发布快照', async () => {
    const first = { ...initial, revision: 'one' };
    vi.mocked(git.open).mockResolvedValue(first);
    await act(async () => { await repository.refresh(); });
    const pending = deferred();
    vi.mocked(git.open).mockReturnValueOnce(pending.promise);
    let background!: Promise<boolean>;
    let manual!: Promise<boolean>;
    await act(async () => {
      background = repository.refresh(true);
      manual = repository.refresh();
    });
    const reread = { ...first };
    await act(async () => { pending.resolve(reread); await Promise.all([background, manual]); });
    expect(repository.snapshot).toBe(reread);
  });

  it('空闲时逐步降低轮询频率，失焦暂停，回到窗口立即刷新', async () => {
    vi.useFakeTimers();
    const first = { ...initial, revision: 'one' };
    vi.mocked(git.open).mockResolvedValue(first);
    await act(async () => { await repository.refresh(); });
    const reads = vi.mocked(git.open).mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(git.open).toHaveBeenCalledTimes(reads + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(git.open).toHaveBeenCalledTimes(reads + 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(15999); });
    expect(git.open).toHaveBeenCalledTimes(reads + 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(git.open).toHaveBeenCalledTimes(reads + 3);
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(git.open).toHaveBeenCalledTimes(reads + 4);
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      await vi.advanceTimersByTimeAsync(120000);
    });
    expect(git.open).toHaveBeenCalledTimes(reads + 4);
    const changed = { ...first, revision: 'two' };
    vi.mocked(git.open).mockResolvedValue(changed);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(repository.snapshot).toBe(changed);
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(git.open).toHaveBeenCalledTimes(reads + 6);
  });

  it('隐藏窗口时取消轮询，恢复可见时刷新并且慢读取不会重叠', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    const reads = vi.mocked(git.open).mock.calls.length;
    await act(async () => {
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(git.open).toHaveBeenCalledTimes(reads);
    const pending = deferred();
    vi.mocked(git.open).mockReturnValueOnce(pending.promise);
    await act(async () => {
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(git.open).toHaveBeenCalledTimes(reads + 1);
    await act(async () => { pending.resolve(initial); });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(git.open).toHaveBeenCalledTimes(reads + 2);
  });

  it('后台刷新、窗口焦点和手动刷新共享未完成的读取，只更新一次状态', async () => {
    const pending = deferred();
    vi.mocked(git.open).mockReturnValueOnce(pending.promise);
    let background!: Promise<boolean>;
    let manual!: Promise<boolean>;
    await act(async () => {
      background = repository.refresh(true);
      window.dispatchEvent(new Event('focus'));
      manual = repository.refresh();
      void repository.refresh();
    });
    expect(git.open).toHaveBeenCalledTimes(2);
    const next = { ...initial, head: 'new' };
    await act(async () => { pending.resolve(next); await Promise.all([background, manual]); });
    expect(repository.snapshot).toBe(next);
    expect(repository.activities.filter(item => item.label === '仓库状态已刷新')).toHaveLength(1);
  });

  it('写操作使旧刷新失效，旧请求结束也不会清除正在进行的新刷新', async () => {
    const obsolete = deferred();
    const current = deferred();
    vi.mocked(git.open).mockReturnValueOnce(obsolete.promise).mockReturnValueOnce(current.promise);
    let oldRefresh!: Promise<boolean>;
    await act(async () => { oldRefresh = repository.refresh(true); });
    const written = { ...initial, head: 'written' };
    vi.spyOn(git, 'stage').mockResolvedValue(written);
    await act(async () => { await repository.stage(['file.ts']); });
    let newRefresh!: Promise<boolean>;
    await act(async () => { newRefresh = repository.refresh(true); });
    await act(async () => { obsolete.resolve(initial); await oldRefresh; });
    expect(repository.snapshot).toBe(written);
    let joined!: Promise<boolean>;
    await act(async () => { joined = repository.refresh(); });
    expect(git.open).toHaveBeenCalledTimes(3);
    const latest = { ...written, head: 'latest' };
    await act(async () => { current.resolve(latest); await Promise.all([newRefresh, joined]); });
    expect(repository.snapshot).toBe(latest);
  });

  it('刷新失败保留当前仓库，解除请求后允许重试', async () => {
    vi.mocked(git.open).mockRejectedValueOnce(new Error('读取失败'));
    await act(async () => { await repository.refresh(); });
    expect(repository.snapshot).toBe(initial);
    expect(repository.notices.at(-1)?.message).toContain('读取失败');
    const next = { ...initial, head: 'recovered' };
    vi.mocked(git.open).mockResolvedValueOnce(next);
    await act(async () => { await repository.refresh(); });
    expect(repository.snapshot).toBe(next);
  });
});

const remote = { ...initial, remote: 'https://example.invalid/alpha.git', head: 'local', hasUpstream: true };
const updated = { ...remote, behind: 2, upstream: { name: 'origin/main', hash: 'remote-tip' }, branches: [{ name: 'origin/feature', current: false, remote: true, lastCommitDate: null, head: 'remote-tip' }] };
async function openRemote(network: ReturnType<typeof deferred<void>>) {
  vi.mocked(git.fetch).mockReturnValueOnce(network.promise);
  vi.mocked(git.open).mockResolvedValue(remote);
  await act(async () => { await repository.open(remote.path); });
}

describe('打开项目后获取远程更新', () => {
  it('无远程配置时只展示本地仓库', () => {
    expect(git.fetch).not.toHaveBeenCalled();
    expect(repository.syncing).toBe(false);
  });

  it('先展示本地内容，后台获取后刷新远程分支和落后数量，手动请求复用本次同步', async () => {
    const network = deferred<void>();
    await openRemote(network);
    expect(repository.snapshot).toBe(remote);
    expect(repository.busy).toBe(false);
    expect(repository.syncing).toBe(true);
    expect(git.fetch).toHaveBeenCalledWith(remote.path);
    let joined!: Promise<boolean>;
    await act(async () => { joined = repository.fetch(); });
    expect(git.fetch).toHaveBeenCalledTimes(1);
    vi.mocked(git.open).mockResolvedValue(updated);
    await act(async () => { network.resolve(undefined); });
    expect(await joined).toBe(true);
    expect(repository.snapshot).toBe(updated);
    expect(repository.syncing).toBe(false);
    expect(repository.notices.at(-1)?.message).toBe('远程分支和提交记录已更新');
  });

  it('同步结束时使旧的本地刷新失效，避免重新显示过期的远程状态', async () => {
    const network = deferred<void>();
    const stale = deferred();
    await openRemote(network);
    vi.mocked(git.open).mockReturnValueOnce(stale.promise).mockResolvedValue(updated);
    let oldRefresh!: Promise<boolean>;
    await act(async () => { oldRefresh = repository.refresh(true); });
    await act(async () => { network.resolve(undefined); });
    expect(repository.snapshot).toBe(updated);
    await act(async () => { stale.resolve(remote); await oldRefresh; });
    expect(repository.snapshot).toBe(updated);
  });

  it('同步期间的写操作完成后才重新读取，保留最新暂存结果', async () => {
    const network = deferred<void>();
    const write = deferred();
    await openRemote(network);
    vi.spyOn(git, 'stage').mockReturnValueOnce(write.promise);
    let writing!: Promise<boolean>;
    await act(async () => { writing = repository.stage(['README.md']); });
    const reads = vi.mocked(git.open).mock.calls.length;
    await act(async () => { network.resolve(undefined); });
    expect(repository.busy).toBe(true);
    expect(git.open).toHaveBeenCalledTimes(reads);
    const staged = { ...updated, head: 'written', files: [{ path: 'README.md', oldPath: null, indexStatus: 'M', worktreeStatus: ' ', staged: true, unstaged: false, untracked: false, conflicted: false }] };
    vi.mocked(git.open).mockResolvedValue(staged);
    await act(async () => { write.resolve({ ...staged, behind: 0 }); await writing; });
    expect(repository.snapshot).toBe(staged);
    expect(repository.syncing).toBe(false);
  });

  it('远程状态读取期间发生写操作时重读最新状态', async () => {
    const network = deferred<void>();
    const stale = deferred();
    await openRemote(network);
    vi.mocked(git.open).mockReturnValueOnce(stale.promise);
    await act(async () => { network.resolve(undefined); });
    const written = { ...updated, head: 'new-local-commit' };
    vi.spyOn(git, 'commit').mockResolvedValueOnce(written);
    await act(async () => { await repository.commit('new local commit'); });
    vi.mocked(git.open).mockResolvedValue(written);
    await act(async () => { stale.resolve(updated); });
    expect(repository.snapshot).toBe(written);
    expect(repository.syncing).toBe(false);
  });

  it('切换项目不等待网络，旧项目的成功或失败均不覆盖当前项目', async () => {
    const alpha = deferred<void>();
    const beta = deferred<void>();
    await openRemote(alpha);
    const other = { ...remote, name: 'Beta', path: 'X:/Projects/Beta' };
    vi.mocked(git.open).mockResolvedValue(other);
    vi.mocked(git.fetch).mockReturnValueOnce(beta.promise);
    await act(async () => { expect(await repository.open(other.path)).toBe(true); });
    expect(repository.snapshot).toBe(other);
    expect(repository.syncing).toBe(true);
    await act(async () => { alpha.reject(new Error('Alpha disconnected')); });
    expect(repository.notices.at(-1)?.message).toBe('已打开 Beta');
    expect(repository.syncing).toBe(true);
    const latest = { ...other, behind: 3 };
    vi.mocked(git.open).mockResolvedValue(latest);
    await act(async () => { beta.resolve(undefined); });
    expect(repository.snapshot).toBe(latest);
    expect(repository.syncing).toBe(false);
  });

  it('切走又切回同一路径时仍隔离旧会话的结果', async () => {
    const old = deferred<void>();
    await openRemote(old);
    const other = { ...initial, path: 'X:/Projects/Beta', name: 'Beta' };
    vi.mocked(git.open).mockResolvedValueOnce(other);
    await act(async () => { await repository.open(other.path); });
    const current = deferred<void>();
    await openRemote(current);
    await act(async () => { old.resolve(undefined); });
    expect(repository.snapshot).toBe(remote);
    expect(repository.syncing).toBe(true);
    vi.mocked(git.open).mockResolvedValue(updated);
    await act(async () => { current.resolve(undefined); });
    expect(repository.snapshot).toBe(updated);
  });

  it('网络失败保留本地内容，并允许手动重试', async () => {
    const network = deferred<void>();
    await openRemote(network);
    await act(async () => { network.reject(new Error('offline')); });
    expect(repository.snapshot).toBe(remote);
    expect(repository.busy).toBe(false);
    expect(repository.syncing).toBe(false);
    expect(repository.notices.at(-1)).toMatchObject({ message: '获取远程更新失败：无法连接远程 Git 服务器。请检查网络、VPN 或代理设置，并确认服务器可以访问。', error: true });
    expect(repository.activities[0].details).toBe('offline');
    vi.mocked(git.open).mockResolvedValue(updated);
    await act(async () => { void repository.fetch(); });
    expect(git.fetch).toHaveBeenCalledTimes(2);
    expect(repository.snapshot).toBe(updated);
    expect(repository.syncing).toBe(false);
  });

  it('移除当前项目后不会被后台同步重新打开', async () => {
    const network = deferred<void>();
    await openRemote(network);
    await act(async () => { expect(repository.removeWorkspace(remote)).toBe(true); });
    await act(async () => { network.resolve(undefined); });
    expect(repository.hasRepository).toBe(false);
    expect(repository.syncing).toBe(false);
    expect(repository.snapshot.path).toBe('');
  });
});

describe('项目快速切换与缓存优化', () => {
  it('切回已访问项目立即展示缓存快照，版本不变保留引用，有变化时无感更新', async () => {
    const alpha = { ...initial, revision: 'alpha-v1' };
    const beta = { ...emptyRepository(), name: 'Beta', path: 'X:/Projects/Beta', branch: 'dev', revision: 'beta-v1' };
    vi.mocked(git.open).mockResolvedValueOnce(alpha).mockResolvedValueOnce(beta);
    await act(async () => { await repository.open(alpha.path); });
    await act(async () => { await repository.open(beta.path); });
    expect(repository.snapshot).toBe(alpha.path === beta.path ? alpha : beta);

    const revalidate = deferred();
    vi.mocked(git.open).mockReturnValueOnce(revalidate.promise);
    let switching!: Promise<boolean>;
    await act(async () => { switching = repository.open(alpha.path); });
    // 立即展示缓存快照且不阻塞界面操作
    expect(repository.snapshot).toBe(alpha);
    expect(repository.busy).toBe(false);

    // 后台返回相同 revision 时保留对象引用，避免下游无谓重刷
    await act(async () => { revalidate.resolve({ ...alpha }); expect(await switching).toBe(true); });
    expect(repository.snapshot).toBe(alpha);

    // 切回 Beta 且后台返回更新后的 revision 时自动刷新到最新快照
    const betaUpdated = { ...beta, revision: 'beta-v2', head: 'new-head' };
    const revalidateBeta = deferred();
    vi.mocked(git.open).mockReturnValueOnce(revalidateBeta.promise);
    await act(async () => { switching = repository.open(beta.path); });
    expect(repository.snapshot).toBe(beta);
    await act(async () => { revalidateBeta.resolve(betaUpdated); expect(await switching).toBe(true); });
    expect(repository.snapshot).toBe(betaUpdated);
  });

  it('冷切换慢仓库时允许中途改点其他项目抢占，并忽略过期切换结果', async () => {
    const slow = deferred();
    const fast = deferred();
    const slowRepo = { ...emptyRepository(), name: 'Slow', path: 'X:/Projects/Slow', branch: 'main', revision: 's1' };
    const fastRepo = { ...emptyRepository(), name: 'Fast', path: 'X:/Projects/Fast', branch: 'main', revision: 'f1' };
    vi.mocked(git.open).mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);

    let slowSwitch!: Promise<boolean>;
    let fastSwitch!: Promise<boolean>;
    await act(async () => { slowSwitch = repository.open(slowRepo.path); });
    expect(repository.activeOperation?.kind).toBe('open');

    // 无需等待 Slow 完成，直接抢占切换到 Fast
    await act(async () => { fastSwitch = repository.open(fastRepo.path); });
    await act(async () => { fast.resolve(fastRepo); expect(await fastSwitch).toBe(true); });
    expect(repository.snapshot).toBe(fastRepo);
    expect(repository.busy).toBe(false);

    // 迟到的 Slow 结果或失败均不影响当前 Fast 仓库
    await act(async () => { slow.reject(new Error('slow failed')); expect(await slowSwitch).toBe(false); });
    expect(repository.snapshot).toBe(fastRepo);
    expect(repository.notices.at(-1)?.message).toBe('已打开 Fast');
  });

  it('缓存瞬切后校验完成前发起写操作会等待校验，目录失效时回滚并取消写入', async () => {
    const alpha = { ...initial, revision: 'alpha-v1' };
    const beta = { ...emptyRepository(), name: 'Beta', path: 'X:/Projects/Beta', branch: 'main', revision: 'beta-v1' };
    vi.mocked(git.open).mockResolvedValueOnce(alpha).mockResolvedValueOnce(beta);
    await act(async () => { await repository.open(alpha.path); });
    await act(async () => { await repository.open(beta.path); });

    // 切回 Alpha，后台校验期间立即触发暂存：写操作等待校验完成后才执行
    const revalidate = deferred();
    const staged = { ...alpha, revision: 'alpha-v2' };
    vi.mocked(git.open).mockReturnValueOnce(revalidate.promise);
    const stageSpy = vi.spyOn(git, 'stage').mockResolvedValueOnce(staged);

    let switching!: Promise<boolean>;
    let staging!: Promise<boolean>;
    await act(async () => { switching = repository.open(alpha.path); });
    expect(repository.snapshot).toBe(alpha);
    await act(async () => { staging = repository.stage(['a.ts']); });
    expect(stageSpy).not.toHaveBeenCalled();

    await act(async () => { revalidate.resolve({ ...alpha }); await Promise.all([switching, staging]); });
    expect(stageSpy).toHaveBeenCalledTimes(1);
    expect(repository.snapshot).toBe(staged);

    // 切回 Beta 但后台发现目录已失效：回滚到 Alpha 且取消写操作
    const broken = deferred();
    vi.mocked(git.open).mockReturnValueOnce(broken.promise);
    await act(async () => { switching = repository.open(beta.path); });
    expect(repository.snapshot).toBe(beta);
    await act(async () => { staging = repository.stage(['b.ts']); });
    await act(async () => {
      broken.reject(new Error('仓库路径不存在'));
      expect(await switching).toBe(false);
      expect(await staging).toBe(false);
    });
    expect(stageSpy).toHaveBeenCalledTimes(1);
    expect(repository.snapshot).toBe(staged);
    expect(repository.notices.at(-1)).toMatchObject({ message: expect.stringContaining('仓库路径不存在'), error: true });
  });
});
