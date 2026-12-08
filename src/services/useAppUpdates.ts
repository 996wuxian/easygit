import { useCallback, useEffect, useRef, useState } from 'react';
import { invokeCommand, isDesktop } from './git';
import { confirmPendingChanges, hasPendingChanges } from './pendingChanges';
import { flushStorage } from './storage';
import { UPDATE_PROGRESS_EVENT, updatesApi, type DownloadProgress, type UpdateInfo } from './updates';

type UpdateStatus = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export const AUTO_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
export const BACKGROUND_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function useAppUpdates() {
  const [status, setStatus] = useState<UpdateStatus>('idle');
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [readyVersion, setReadyVersion] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const statusRef = useRef<UpdateStatus>('idle');
  const infoRef = useRef<UpdateInfo | null>(null);
  const readyVersionRef = useRef<string | null>(null);
  const lastCheckedAtRef = useRef<number | null>(null);

  statusRef.current = status;
  infoRef.current = info;
  readyVersionRef.current = readyVersion;

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isDesktop()) {
      void import('@tauri-apps/api/event').then(async ({ listen }) => {
        const stop = await listen<DownloadProgress>(UPDATE_PROGRESS_EVENT, event => { if (!disposed) setProgress(event.payload); });
        if (disposed) stop(); else unlisten = stop;
      }).catch(() => { /* Updates still finish when progress events are unavailable. */ });
    }
    return () => { disposed = true; mounted.current = false; unlisten?.(); };
  }, []);

  const runCheck = useCallback(async (automatic: boolean) => {
    if (busy.current) return;
    const prevStatus = statusRef.current;
    const prevInfo = infoRef.current;
    const prevReadyVersion = readyVersionRef.current;
    const preserveExisting = automatic && prevInfo !== null;
    busy.current = true;
    setStatus('checking');
    if (!preserveExisting) {
      setInfo(null);
      setReadyVersion(null);
      readyVersionRef.current = null;
      setProgress(null);
      setError(null);
    }
    try {
      const result = await updatesApi.check();
      const checkedAt = Date.now();
      lastCheckedAtRef.current = checkedAt;
      if (mounted.current) {
        setLastCheckedAt(checkedAt);
        setInfo(result);
        setError(null);
        const keepReady = preserveExisting
          && prevStatus === 'ready'
          && prevReadyVersion !== null
          && result.hasUpdate
          && result.canInstall
          && result.latestVersion === prevReadyVersion;
        if (keepReady) {
          setStatus('ready');
        } else {
          setReadyVersion(null);
          readyVersionRef.current = null;
          setProgress(null);
          setStatus(result.hasUpdate ? 'available' : 'current');
        }
      }
    } catch (reason) {
      const checkedAt = Date.now();
      lastCheckedAtRef.current = checkedAt;
      if (mounted.current) {
        setLastCheckedAt(checkedAt);
        if (preserveExisting) {
          setStatus(prevStatus);
        } else {
          setError(message(reason));
          setStatus('error');
        }
      }
    } finally { busy.current = false; }
  }, []);

  const check = useCallback(() => runCheck(false), [runCheck]);

  const checkIfStale = useCallback(async (maxAgeMs = AUTO_RECHECK_INTERVAL_MS) => {
    if (!isDesktop() || busy.current) return;
    const last = lastCheckedAtRef.current;
    if (last !== null) {
      const elapsed = Date.now() - last;
      if (elapsed >= 0 && elapsed < maxAgeMs) return;
    }
    await runCheck(true);
  }, [runCheck]);

  useEffect(() => {
    if (!isDesktop()) return;
    void runCheck(true);
    const timer = window.setInterval(() => {
      void checkIfStale(BACKGROUND_CHECK_INTERVAL_MS);
    }, BACKGROUND_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [runCheck, checkIfStale]);

  const install = useCallback(async () => {
    if (busy.current || !info?.hasUpdate || !info.canInstall) return;
    busy.current = true;
    try {
      let targetVersion = readyVersionRef.current;
      if (targetVersion !== info.latestVersion) {
        setStatus('downloading');
        setProgress({ downloadedBytes: 0, totalBytes: 0 });
        setError(null);
        const downloaded = await updatesApi.download();
        targetVersion = downloaded.latestVersion;
        readyVersionRef.current = targetVersion;
        if (mounted.current) {
          setInfo(downloaded);
          setReadyVersion(targetVersion);
        }
      }

      if (hasPendingChanges() && isDesktop()) {
        try { await invokeCommand<void>('show_main_window'); } catch { /* Continue confirming even if restoring fails. */ }
      }
      if (!await confirmPendingChanges()) {
        if (mounted.current) {
          setStatus('ready');
          setError(null);
        }
        return;
      }

      if (mounted.current) {
        setStatus('installing');
        setError(null);
      }
      await flushStorage();
      await updatesApi.install();
    } catch (reason) {
      if (mounted.current) {
        setError(message(reason));
        setStatus('error');
      }
    } finally { busy.current = false; }
  }, [info]);

  const openLink = useCallback(async (url?: string) => {
    try { await updatesApi.openLink(url); }
    catch (reason) { if (mounted.current) setError(message(reason)); }
  }, []);

  return { status, info, readyVersion, progress, error, lastCheckedAt, check, checkIfStale, install, openLink };
}
