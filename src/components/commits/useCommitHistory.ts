import { useCallback, useEffect, useRef, useState } from 'react';
import { git, type GitBranch, type HistoryPage, type RepositorySnapshot } from '../../services/git';

export const branchKey = (branch: GitBranch) => JSON.stringify([branch.remote, branch.name]);

interface HistoryState {
  context: string;
  value: HistoryPage | null;
  loading: boolean;
  error: string | null;
  failedOffset?: number;
}

export function useCommitHistory(snapshot: RepositorySnapshot, controlled?: { scope?: string; search?: string }) {
  const [internalScope, setScope] = useState('current');
  const [internalSearch, setSearch] = useState('');
  const scope = controlled?.scope ?? internalScope;
  const search = controlled?.search ?? internalSearch;
  const [keyword, setKeyword] = useState('');
  const [state, setState] = useState<HistoryState | null>(null);
  const requestRef = useRef<{ context: string; offset: number; pending: boolean } | null>(null);
  const path = snapshot.path;
  const reference = snapshot.branches.find(branch => branchKey(branch) === scope);
  const referenceName = reference?.name;
  const referenceRemote = reference?.remote;
  const referenceHead = reference?.head;
  const referenceExists = Boolean(reference);
  const missingReference = scope !== 'current' && !referenceExists;
  const canRead = Boolean(path && !missingReference && (referenceExists ? referenceHead : snapshot.head));
  const filtered = scope !== 'current' || Boolean(keyword);
  const context = JSON.stringify([path, snapshot.head, snapshot.branch, snapshot.upstream?.name, snapshot.upstream?.hash, scope, referenceHead, missingReference, keyword]);
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback((offset: number, previous: HistoryPage | null, retry = false) => {
    const last = requestRef.current;
    if (!canRead || (last?.context === context && (last.pending || (last.offset === offset && !retry)))) return;
    const request = { context, offset, pending: true };
    requestRef.current = request;
    setState({ context, value: previous, loading: true, error: null });
    void git.history(path, {
      reference: referenceName ? { name: referenceName, remote: referenceRemote ?? false } : null,
      query: keyword, offset, expectedKey: offset > 0 ? previous?.key ?? null : null,
    }).then(batch => {
      if (requestRef.current !== request) return;
      const commits = [...(previous?.commits ?? [])];
      const seen = new Set(commits.map(commit => commit.hash));
      for (const commit of batch.commits) {
        if (seen.has(commit.hash)) continue;
        seen.add(commit.hash);
        commits.push(commit);
      }
      const nextOffset = batch.nextOffset !== null && batch.nextOffset > offset ? batch.nextOffset : null;
      setState({ context, value: { ...batch, commits, nextOffset }, loading: false, error: null });
    }).catch(reason => {
      if (requestRef.current === request) {
        setState({ context, value: previous, loading: false, error: String(reason), failedOffset: offset });
      }
    }).finally(() => { request.pending = false; });
  }, [canRead, context, path, keyword, referenceName, referenceRemote]);

  useEffect(() => {
    if (filtered) load(0, null);
    return () => { if (requestRef.current?.context === context) requestRef.current = null; };
  }, [context, filtered, load]);

  const current = state?.context === context ? state : null;
  const value = current?.value ?? null;
  const loading = current?.loading ?? (filtered && canRead);
  const error = missingReference ? '所选历史分支已不存在，请重新选择分支。' : current?.error ?? null;
  const nextOffset = value ? value.nextOffset : !filtered && snapshot.commits.length >= 10 ? 0 : null;
  const hasMore = canRead && nextOffset !== null;
  const loadMore = useCallback(() => {
    if (hasMore && !loading && !error && nextOffset !== null) load(nextOffset, value);
  }, [hasMore, loading, error, nextOffset, load, value]);
  const stale = Boolean(error?.includes('分支历史已变化'));
  const failedOffset = current?.failedOffset;

  return { scope, setScope, search, setSearch, context, loading, error, filtered, loaded: value !== null, hasMore, loadMore, stale,
    commits: value?.commits ?? (filtered ? [] : snapshot.commits),
    retry: failedOffset !== undefined
      ? () => load(stale ? 0 : failedOffset, stale ? null : value, true)
      : undefined,
  };
}
