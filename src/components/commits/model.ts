import type { CommitAction, GitCommit, RepositorySnapshot } from '../../services/git';

export function cherryPickReason(snapshot: RepositorySnapshot, commit: GitCommit): string {
  if (snapshot.operation || snapshot.files.some(file => file.conflicted)) return '请先完成当前 Git 操作及冲突处理';
  if (!snapshot.head || !snapshot.branch || snapshot.branch.startsWith('detached@')) return '请先切换到已有提交的本地分支';
  if (commit.parents.length > 1) return '合并提交需要指定主线父提交，暂不支持拣选';
  if (commit.local || commit.hash === snapshot.head) return '当前分支已包含此提交，无需重复拣选';
  if (snapshot.files.length) return '拣选提交需要干净的工作区，请先提交或保存更改';
  return '';
}

export function commitActionReason(snapshot: RepositorySnapshot, commit: GitCommit, action: CommitAction): string {
  if (snapshot.operation || snapshot.files.some(file => file.conflicted)) return '请先完成当前 Git 操作及冲突处理';
  if (snapshot.branch.startsWith('detached@')) return '请先切换到本地分支';
  if (!commit.local) return '所选提交不属于当前本地分支';
  if (action !== 'revert' && commit.remote) return '已推送的提交请使用反向提交，保留共享历史';
  if (action !== 'revert' && commit.hash !== snapshot.head) return '仅支持撤回最新提交，较早提交请使用反向提交';
  if (action === 'revert' && commit.parents.length > 1) return '合并提交需要选择主线父提交，暂不支持反向提交';
  if (action === 'revert' && snapshot.files.length) return '反向提交需要干净的工作区，请先处理未提交更改';
  return '';
}

export function commitStatus(commit: GitCommit, hasUpstream: boolean) {
  if (!commit.local && !commit.remote) return { label: '其他分支', kind: 'other' };
  if (!hasUpstream) return { label: '本地提交', kind: 'local' };
  if (commit.local && commit.remote) return { label: '已同步', kind: 'synced' };
  return commit.remote ? { label: '待拉取', kind: 'incoming' } : { label: '待推送', kind: 'outgoing' };
}

export const commitGraphRowHeight = 56;
const nodeY = commitGraphRowHeight / 2;
const sideColors = 7;

export function buildCommitGraph(commits: readonly GitCommit[]) {
  const remaining = new Set(commits.map(commit => commit.hash));
  const lanes: ({ hash: string; color: number; joining?: boolean } | null)[] = [];
  let lastColumn = 0;
  let nextColor = 1;
  function vacantLane(after = -1, avoid = after) {
    const right = lanes.findIndex((hash, index) => hash === null && index > after);
    if (right >= 0) return right;
    const left = lanes.findIndex((hash, index) => hash === null && index !== avoid);
    return left >= 0 ? left : lanes.length;
  }

  const layout = commits.map(commit => {
    const reserved = lanes.findIndex(lane => lane?.hash === commit.hash && !lane.joining);
    const column = reserved >= 0 ? reserved : vacantLane();
    const arrivals: { column: number; color: number }[] = [];
    const passing = lanes.flatMap((lane, index) => {
      if (!lane || index === column) return [];
      const track = { column: index, color: lane.color };
      if (lane.hash !== commit.hash) return [track];
      arrivals.push(track);
      return [];
    });
    const usedColors = new Set([...passing, ...arrivals].map(lane => lane.color));
    function takeColor() {
      for (let attempt = 0; attempt < sideColors; attempt++) {
        const candidate = nextColor;
        nextColor = nextColor % sideColors + 1;
        if (!usedColors.has(candidate)) { usedColors.add(candidate); return candidate; }
      }
      const reused = nextColor;
      nextColor = nextColor % sideColors + 1;
      return reused;
    }
    const color = lanes[column]?.color ?? (column === 0 ? 0 : takeColor());
    usedColors.add(color);
    const links: { column: number; color: number }[] = [];
    let firstOutside = false;
    let mergeOutside = false;

    remaining.delete(commit.hash);
    // Keep every live lane in its column. Reuse gaps when new branches appear.
    lanes[column] = null;
    arrivals.forEach(track => { lanes[track.column] = null; });
    [...new Set(commit.parents)].forEach((parent, index) => {
      if (!remaining.has(parent)) {
        if (index === 0) firstOutside = true;
        else mergeOutside = true;
        return;
      }
      const existing = lanes.findIndex(lane => lane?.hash === parent && !lane.joining);
      // Give a shared parent its own approach so the two lines meet at its node.
      const lane = index === 0 ? column : vacantLane(Math.max(column, existing), column);
      const linkColor = index === 0 ? color : takeColor();
      lanes[lane] = { hash: parent, color: linkColor, joining: existing >= 0 };
      links.push({ column: lane, color: linkColor });
    });
    lastColumn = Math.max(lastColumn, column, ...links.map(link => link.column));
    const rowColumn = Math.max(column, ...[...passing, ...arrivals, ...links].map(track => track.column));
    const outsideColor = mergeOutside ? takeColor() : undefined;
    return { column, rowColumn, color, hasIncoming: reserved >= 0, passing, arrivals, links, firstOutside, outsideColor };
  });

  const spacing = Math.min(11, Math.max(7, Math.round(54 / Math.max(1, lastColumn))));
  const x = (column: number) => 10 + column * spacing;
  const rows = layout.map(({ column, rowColumn, color, hasIncoming, passing, arrivals, links, firstOutside, outsideColor }) => {
    const nodeX = x(column);
    const tracks = passing.map(lane => ({ d: `M${x(lane.column)} 0V${commitGraphRowHeight}`, color: lane.color }));
    if (hasIncoming) tracks.push({ d: `M${nodeX} 0V${nodeY}`, color });
    const parents = links.map(link => {
      const endX = x(link.column);
      const curved = link.column !== column;
      const d = `M${nodeX} ${nodeY}${curved ? `C${nodeX} 34 ${endX} 38 ${endX} 45` : ''}V${commitGraphRowHeight}`;
      return { d, color: link.color, curved };
    });
    const joins = arrivals.map(track => {
      const startX = x(track.column);
      return { d: `M${startX} 0V11C${startX} 18 ${nodeX} 22 ${nodeX} ${nodeY}`, color: track.color, curved: true };
    });
    const continuations: { d: string; color: number }[] = [];
    if (firstOutside) continuations.push({ d: `M${nodeX} ${nodeY + 6}V43`, color });
    if (outsideColor !== undefined) continuations.push({ d: `M${nodeX} ${nodeY}Q${nodeX} 36 ${nodeX + 6} 41`, color: outsideColor });
    return { column, width: x(rowColumn) + 14, color, x: nodeX, tracks, parents, joins, continuations };
  });
  return { width: x(lastColumn) + 14, rows };
}
