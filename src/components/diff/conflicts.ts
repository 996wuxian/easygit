export interface ConflictBlock {
  start: number; end: number; ours: string; theirs: string;
  lines: { start: number; base: number; divider: number; end: number };
}

function marker(line: string, character: string, size: number, label = true) {
  const value = line.replace(/\r?\n$/, '');
  const prefix = character.repeat(size);
  return value.startsWith(prefix) && (value.length === size || label && value[size] === ' ');
}

function isMarker(line: string, size: number) {
  return line.length > 0 && '<|=>'.includes(line[0]) && marker(line.replace(/\r$/, ''), line[0], size, line[0] !== '=');
}

export function hasConflictMarkers(content: string, size = 7) {
  return content.split('\n').some(line => isMarker(line, size));
}

// Keep exact source slices so choosing a block preserves line endings and nearby edits.
export function parseConflictDocument(content: string, size = 7) {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const offsets = [0];
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length);
  const blocks: ConflictBlock[] = [];
  const unmatched: number[] = [];
  for (let start = 0; start < lines.length; start++) {
    if (!isMarker(lines[start], size)) continue;
    if (lines[start][0] !== '<') { unmatched.push(start); continue; }
    let base = -1;
    let divider = -1;
    let end = start + 1;
    for (; end < lines.length; end++) {
      if (marker(lines[end], '<', size)) break;
      if (divider < 0 && marker(lines[end], '|', size)) base = end;
      if (divider < 0 && marker(lines[end], '=', size, false)) divider = end;
      if (divider >= 0 && marker(lines[end], '>', size)) break;
    }
    if (divider < 0 || end >= lines.length || !marker(lines[end], '>', size)) { unmatched.push(start); continue; }
    blocks.push({
      start: offsets[start], end: offsets[end + 1], lines: { start, base, divider, end },
      ours: content.slice(offsets[start + 1], offsets[base >= 0 ? base : divider]),
      theirs: content.slice(offsets[divider + 1], offsets[end]),
    });
    start = end;
  }
  return { blocks, unmatched };
}

export function parseConflictBlocks(content: string, size = 7) {
  return parseConflictDocument(content, size).blocks;
}

export function acceptConflictBlock(content: string, block: ConflictBlock, side: 'ours' | 'theirs' | 'both') {
  return content.slice(0, block.start) + (side === 'both' ? block.ours + block.theirs : block[side]) + content.slice(block.end);
}
