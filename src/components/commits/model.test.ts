import { describe, expect, it } from 'vitest';
import { emptyRepository, type GitCommit } from '../../services/git';
import { buildCommitGraph, cherryPickReason, commitActionReason, commitStatus } from './model';

const commit = (hash: string, parents: string[], local = true, remote = false): GitCommit => ({ hash, shortHash: hash, subject: hash, author: 'Author', date: '2026-10-21T00:00:00Z', parents, refs: [], local, remote });

describe('commit history presentation', () => {
  it('permits picking commits from other branches and protects existing history and merge commits', () => {
    const state = { ...emptyRepository(), branch: 'main', head: 'tip' };
    expect(cherryPickReason(state, commit('other', ['base'], false, true))).toBe('');
    expect(cherryPickReason(state, commit('old', ['base']))).toContain('已包含');
    expect(cherryPickReason(state, commit('merge', ['one', 'two'], false))).toContain('主线');
    expect(cherryPickReason({ ...state, branch: 'detached@tip' }, commit('other', [], false))).toContain('本地分支');
    expect(cherryPickReason({ ...state, operation: 'rebase' }, commit('other', [], false))).toContain('Git 操作');
  });
  it('limits undo to the unpublished tip and permits reverting older unpublished commits only when clean', () => {
    const state = { ...emptyRepository(), branch: 'main', head: 'tip' };
    expect(commitActionReason(state, commit('tip', ['old']), 'soft')).toBe('');
    expect(commitActionReason(state, commit('old', ['base']), 'mixed')).toContain('最新');
    expect(commitActionReason(state, commit('old', ['base']), 'revert')).toBe('');
    expect(commitActionReason(state, commit('tip', ['old'], true, true), 'soft')).toContain('已推送');
    expect(commitActionReason(state, commit('tip', ['old'], true, true), 'revert')).toBe('');
    expect(commitActionReason(state, commit('remote', ['old'], false, true), 'revert')).toContain('不属于');
    expect(commitActionReason(state, commit('tip', ['left', 'right']), 'revert')).toContain('合并提交');
    expect(commitActionReason({ ...state, operation: 'merge' }, commit('tip', []), 'soft')).toContain('Git 操作');
    expect(commitActionReason({ ...state, branch: 'detached@tip' }, commit('tip', []), 'soft')).toContain('本地分支');
    expect(commitActionReason({ ...state, files: [{ path: 'new', oldPath: null, indexStatus: '?', worktreeStatus: '?', staged: false, unstaged: true, untracked: true, conflicted: false }] }, commit('tip', []), 'revert')).toContain('干净');
  });
  it('distinguishes shared, outgoing, incoming, and local-only history', () => {
    expect(commitStatus(commit('a', [], true, true), true).label).toBe('已同步');
    expect(commitStatus(commit('a', []), true).label).toBe('待推送');
    expect(commitStatus(commit('b', [], false, true), true).label).toBe('待拉取');
    expect(commitStatus(commit('a', []), false).label).toBe('本地提交');
  });

  it('joins divergent tips at their common parent without inventing an edge between the tips', () => {
    const graph = buildCommitGraph([commit('local', ['base']), commit('remote', ['base'], false, true), commit('base', [])]);
    expect(graph.rows.map(row => row.column)).toEqual([0, 1, 0]);
    expect(graph.rows[0].parents).toEqual([{ d: 'M10 28V56', color: 0, curved: false }]);
    expect(graph.rows[1].tracks).toEqual([{ d: 'M10 0V56', color: 0 }]);
    expect(graph.rows[1].parents).toEqual([{ d: 'M21 28V56', color: 1, curved: false }]);
    expect(graph.rows[2].tracks).toEqual([{ d: 'M10 0V28', color: 0 }]);
    expect(graph.rows[2].joins).toEqual([{ d: 'M21 0V11C21 18 10 22 10 28', color: 1, curved: true }]);
  });

  it('shows both parents of a merge and handles empty histories', () => {
    const graph = buildCommitGraph([commit('merge', ['first', 'side-tip']), commit('first', ['base']), commit('side-tip', ['side-root']), commit('side-root', ['base']), commit('base', [])]);
    expect(graph.rows[0].parents).toHaveLength(2);
    expect(graph.rows.map(row => row.column)).toEqual([0, 0, 1, 1, 0]);
    const sideColor = graph.rows[0].parents[1].color;
    expect(sideColor).not.toBe(graph.rows[0].color);
    expect(graph.rows[1].tracks).toContainEqual({ d: 'M21 0V56', color: sideColor });
    expect(graph.rows.slice(2, 4).map(row => row.color)).toEqual([sideColor, sideColor]);
    expect(graph.rows[2].parents[0].color).toBe(sideColor);
    expect(graph.rows[3].parents[0].color).toBe(sideColor);
    expect(graph.rows[4].color).toBe(0);
    expect(buildCommitGraph([])).toEqual({ width: 24, rows: [] });
  });

  it('keeps passing branches in place and reuses the freed column on successive merges', () => {
    const graph = buildCommitGraph([
      commit('m1', ['m2', 'short-1', 'long', 'outside']),
      commit('short-1', ['old']),
      commit('m2', ['m3', 'short-2']),
      commit('short-2', ['m3']),
      commit('m3', ['base', 'short-3']),
      commit('short-3', ['base']),
      commit('long', ['base']),
      commit('base', []),
    ]);
    expect(graph.rows.map(row => row.column)).toEqual([0, 1, 0, 1, 0, 1, 2, 0]);
    for (const row of graph.rows.slice(1, 6)) {
      expect(row.tracks).toContainEqual({ d: 'M32 0V56', color: graph.rows[6].color });
    }
    expect(new Set([1, 3, 5, 6].map(index => graph.rows[index].color)).size).toBe(4);
    expect(graph.width).toBe(46);
    expect(graph.rows[0].parents).toHaveLength(3);
    expect(graph.rows[0].continuations).toHaveLength(1);
  });

  it('shows omitted parents locally without allocating lanes or connecting unrelated search results', () => {
    const graph = buildCommitGraph([
      commit('merge', ['main', 'hidden-a', 'hidden-b']),
      commit('main', ['older']),
      commit('match', ['unmatched']),
    ]);
    expect(graph.width).toBe(24);
    expect(graph.rows.every(row => row.column === 0)).toBe(true);
    expect(graph.rows[0].parents).toHaveLength(1);
    expect(graph.rows[0].continuations).toHaveLength(1);
    expect(graph.rows[1].parents).toEqual([]);
    expect(graph.rows[1].continuations).toEqual([{ d: 'M10 34V43', color: 0 }]);
    expect(graph.rows[2].tracks).toEqual([]);
  });

  it('draws successive merges into the same branch on distinct routes and joins at the shared commit', () => {
    const graph = buildCommitGraph([
      commit('merge-new', ['merge-old', 'side-new']),
      commit('side-new', ['side-old']),
      commit('merge-old', ['base', 'side-old']),
      commit('side-old', ['base']),
      commit('base', []),
    ]);
    const [newer, sideTip, older, shared, base] = graph.rows;
    const feature = newer.parents[1].color;
    const mergeRoute = older.parents[1].color;
    expect(mergeRoute).not.toBe(feature);
    expect(sideTip.color).toBe(feature);
    expect(older.tracks).toContainEqual({ d: 'M21 0V56', color: feature });
    expect(older.parents[1].d).toBe('M10 28C10 34 32 38 32 45V56');
    expect(shared.color).toBe(feature);
    expect(shared.joins).toEqual([{ d: 'M32 0V11C32 18 21 22 21 28', color: mergeRoute, curved: true }]);
    expect(base.joins[0].color).toBe(feature);
    expect(sideTip.width).toBeLessThan(shared.width);
  });
});
