import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { git, isDesktop } from './git';
import type { RecentRepository } from './useRepository';

const POLL_INTERVAL = 30_000;

export function useRepositoryChangeCounts(workspaces: RecentRepository[], selectedPath: string, selectedCount: number) {
  const [counts, setCounts] = useState(() => new Map<string, number>());
  const lastRead = useRef(new Map<string, number>());
  const update = useCallback((path: string, count: number) => {
    lastRead.current.set(path, Date.now());
    setCounts(previous => {
      if ((previous.get(path) ?? 0) === count) return previous;
      const next = new Map(previous);
      if (count > 0) next.set(path, count);
      else next.delete(path);
      return next;
    });
  }, []);

  // 切走时保留最近一次快照的计数，当前仓库不再发起额外的 Git 读取。
  useLayoutEffect(() => {
    if (selectedPath) update(selectedPath, selectedCount);
  }, [selectedPath, selectedCount, update]);

  useEffect(() => {
    const paths = new Set(workspaces.map(item => item.path).filter(Boolean));
    for (const path of lastRead.current.keys()) {
      if (!paths.has(path)) lastRead.current.delete(path);
    }
    setCounts(previous => Array.from(previous.keys()).every(path => paths.has(path))
      ? previous : new Map(Array.from(previous).filter(([path]) => paths.has(path))));
    const backgroundPaths = Array.from(paths).filter(path => path !== selectedPath);
    if (!backgroundPaths.length || !isDesktop()) return;

    let disposed = false;
    let focused = document.hasFocus();
    let reading = false;
    let timer: number | undefined;
    const active = () => !disposed && focused && document.visibilityState === 'visible';
    const schedule = (delay: number, force = false) => {
      window.clearTimeout(timer);
      if (active() && !reading) timer = window.setTimeout(() => void scan(force), delay);
    };
    const scan = async (force: boolean) => {
      reading = true;
      // 串行读取，切换、分组或排序时跳过刚刚检查过的项目。
      for (const path of backgroundPaths) {
        if (!active()) break;
        const checked = lastRead.current.get(path);
        if (!force && checked !== undefined && Date.now() - checked < POLL_INTERVAL) continue;
        const count = await git.changeCount(path).catch(() => 0);
        if (!disposed) update(path, count);
      }
      reading = false;
      schedule(POLL_INTERVAL, true);
    };
    const focus = () => { focused = true; schedule(250, true); };
    const blur = () => { focused = false; window.clearTimeout(timer); };
    const visibility = () => document.visibilityState === 'visible' && document.hasFocus() ? focus() : blur();
    schedule(250);
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [workspaces, selectedPath, update]);

  return counts;
}
