type Side = 'ours' | 'base' | 'theirs';
interface Segment { text: string; side?: Side; label?: string }
interface Marker { start: number; end: number; size: number }

// Keep the two parent columns and original line endings. Only split at complete
// conflicts, so even a large patch needs just a few DOM nodes per conflict.
export function parseCombinedDiff(diff: string) {
  const segments: Segment[] = [];
  const starts: number[] = [];
  let opening: Marker | undefined;
  let base: Marker | undefined;
  let divider: Marker | undefined;
  let cursor = 0;
  function append(end: number, side?: Side, label?: string) {
    if (end > cursor) segments.push({ text: diff.slice(cursor, end), side, label });
    cursor = end;
  }

  // A '-' in either parent column denotes a removed line, not a working-tree marker.
  const markers = /^(?:diff --|@@|[+ ]{2}(<+|\|+|=+|>+)( [^\n]*)?\r?(?:\n|$))/gm;
  for (const match of diff.matchAll(markers)) {
    const token = match[1];
    if (!token) {
      opening = undefined;
      continue;
    }
    const marker = { start: match.index, end: match.index + match[0].length, size: token.length };
    if (token[0] === '<') {
      opening = marker;
      base = divider = undefined;
      continue;
    }
    if (!opening || marker.size !== opening.size) continue;
    if (token[0] === '|' && !divider) base = marker;
    if (token[0] === '=' && !match[2] && !divider) divider = marker;
    if (token[0] !== '>') continue;
    if (divider) {
      append(opening.start);
      starts.push(segments.length);
      append(opening.end, 'ours', `冲突 ${starts.length} · 当前版本`);
      if (base) {
        append(base.start, 'ours');
        append(base.end, 'base', '共同祖先');
      }
      append(divider.start, base ? 'base' : 'ours');
      append(divider.end, 'theirs', '传入版本');
      append(marker.start, 'theirs');
      append(marker.end, 'theirs', '冲突结束');
    }
    opening = undefined;
  }
  append(diff.length);
  return { segments, starts };
}
