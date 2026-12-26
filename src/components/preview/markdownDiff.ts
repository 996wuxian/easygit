export interface FrontmatterEntry {
  key: string;
  value: string;
}

export interface ParsedFrontmatter {
  entries: FrontmatterEntry[];
  raw: string;
}

export type MarkdownDiffStatus = 'unchanged' | 'added' | 'removed' | 'changed';

export interface MarkdownDiffBlock {
  id: string;
  markdown: string;
  status: MarkdownDiffStatus;
}

export interface MarkdownDiffSide {
  frontmatter: (ParsedFrontmatter & { status: MarkdownDiffStatus }) | null;
  blocks: MarkdownDiffBlock[];
  referenceDefs: string;
}

export interface MarkdownDiffStats {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
}

export type MarkdownUnifiedFrontmatter =
  | { status: 'unchanged'; modified: ParsedFrontmatter }
  | { status: 'added'; modified: ParsedFrontmatter }
  | { status: 'removed'; original: ParsedFrontmatter }
  | { status: 'changed'; original: ParsedFrontmatter; modified: ParsedFrontmatter };

export type MarkdownUnifiedItem =
  | { id: string; status: 'unchanged'; markdown: string }
  | { id: string; status: 'added'; markdown: string }
  | { id: string; status: 'removed'; markdown: string }
  | { id: string; status: 'changed'; originalMarkdown: string; modifiedMarkdown: string };

export interface MarkdownUnifiedDiff {
  frontmatter: MarkdownUnifiedFrontmatter | null;
  items: MarkdownUnifiedItem[];
  originalRefDefs: string;
  modifiedRefDefs: string;
}

export type MarkdownUnifiedDisplayEntry =
  | { kind: 'item'; item: MarkdownUnifiedItem }
  | { kind: 'collapsed'; id: string; items: Extract<MarkdownUnifiedItem, { status: 'unchanged' }>[] };

export interface MarkdownDiffResult {
  original: MarkdownDiffSide;
  modified: MarkdownDiffSide;
  unified: MarkdownUnifiedDiff;
  stats: MarkdownDiffStats;
}

export const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
const MAX_LCS_CELLS = 400_000;

export function parseFrontmatter(source: string): { frontmatter: ParsedFrontmatter | null; body: string } {
  const normalized = source.replace(/^\uFEFF/, '');
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!match) return { frontmatter: null, body: normalized };

  const raw = match[1];
  const entries: FrontmatterEntry[] = [];
  const lines = raw.split(/\r?\n/);

  let current: FrontmatterEntry | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const kv = /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (kv) {
      const value = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
      current = { key: kv[1], value };
      entries.push(current);
    } else if (current && (/^\s+-\s+/.test(line) || /^\s+/.test(line))) {
      const item = trimmed.replace(/^-\s+/, '').replace(/^(['"])(.*)\1$/, '$2');
      current.value = current.value ? `${current.value}, ${item}` : item;
    }
  }

  if (!entries.length) return { frontmatter: null, body: normalized };

  return {
    frontmatter: { entries, raw },
    body: normalized.slice(match[0].length),
  };
}

function fenceOpenInfo(line: string): { char: '`' | '~'; length: number } | null {
  const match = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
  if (!match) return null;
  return { char: match[1][0] as '`' | '~', length: match[1].length };
}

function isFenceClose(line: string, fence: { char: '`' | '~'; length: number }): boolean {
  const escaped = fence.char === '`' ? '`' : '~';
  return new RegExp(`^[ ]{0,3}${escaped}{${fence.length},}[ \\t]*$`).test(line);
}

function isHeading(line: string): boolean {
  return /^[ ]{0,3}#{1,6}(?:[ \t]+|$)/.test(line);
}

function isThematicBreak(line: string): boolean {
  return /^[ ]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line);
}

function isSetextUnderline(line: string): boolean {
  return /^[ ]{0,3}(?:=+|-+)[ \t]*$/.test(line);
}

function isTableDivider(line: string): boolean {
  return /^[ ]{0,3}\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/.test(line)
    || /^[ ]{0,3}\|[ \t]*:?-{2,}:?[ \t]*\|[ \t]*$/.test(line);
}

function isReferenceDefinition(line: string): boolean {
  return /^[ ]{0,3}\[[^\]]+\]:[ \t]*\S+/.test(line);
}

export function extractReferenceDefinitions(body: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const defs: string[] = [];
  let fence: { char: '`' | '~'; length: number } | null = null;
  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const open = fenceOpenInfo(line);
    if (open) {
      fence = open;
      continue;
    }
    if (isReferenceDefinition(line)) {
      defs.push(line);
    }
  }
  return defs.join('\n');
}

export function splitMarkdownBlocks(body: string): string[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    // Skip blank lines between blocks.
    while (i < lines.length && lines[i].trim() === '') i += 1;
    if (i >= lines.length) break;

    const line = lines[i];

    // 1. Fenced code block.
    const fence = fenceOpenInfo(line);
    if (fence) {
      const start = i;
      i += 1;
      while (i < lines.length && !isFenceClose(lines[i], fence)) i += 1;
      if (i < lines.length) i += 1;
      blocks.push(lines.slice(start, i).join('\n'));
      continue;
    }

    // 2. ATX Heading.
    if (isHeading(line)) {
      blocks.push(line);
      i += 1;
      continue;
    }

    // 3. Thematic break.
    if (isThematicBreak(line)) {
      blocks.push(line);
      i += 1;
      continue;
    }

    // 4. Blockquote (including GFM alerts).
    if (/^[ ]{0,3}>/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length && lines[i].trim() !== '' && (/^[ ]{0,3}>/.test(lines[i]) || (!isHeading(lines[i]) && !fenceOpenInfo(lines[i])))) {
        i += 1;
      }
      blocks.push(lines.slice(start, i).join('\n'));
      continue;
    }

    // 5. GFM Table.
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const start = i;
      i += 2;
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) i += 1;
      blocks.push(lines.slice(start, i).join('\n'));
      continue;
    }

    // 6. List block (keeps contiguous list items and indented continuations together).
    if (/^[ ]{0,3}(?:[-*+]|\d+[.)])[ \t]+/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length) {
        if (lines[i].trim() === '') break;
        if (fenceOpenInfo(lines[i]) || isHeading(lines[i]) || isThematicBreak(lines[i])) break;
        i += 1;
      }
      blocks.push(lines.slice(start, i).join('\n'));
      continue;
    }

    // 7. Reference link definitions grouped together (excluded from visible diff noise if purely defs? Keep as block so raw order matches).
    if (isReferenceDefinition(line)) {
      const start = i;
      i += 1;
      while (i < lines.length && isReferenceDefinition(lines[i])) i += 1;
      blocks.push(lines.slice(start, i).join('\n'));
      continue;
    }

    // 8. Paragraph or Setext heading.
    const start = i;
    i += 1;
    while (i < lines.length && lines[i].trim() !== '') {
      if (isSetextUnderline(lines[i])) {
        i += 1;
        break;
      }
      if (fenceOpenInfo(lines[i]) || isHeading(lines[i]) || /^[ ]{0,3}>/.test(lines[i]) || /^[ ]{0,3}(?:[-*+]|\d+[.)])[ \t]+/.test(lines[i]) || isThematicBreak(lines[i])) {
        break;
      }
      if (lines[i].includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        break;
      }
      i += 1;
    }
    blocks.push(lines.slice(start, i).join('\n'));
  }

  return blocks.filter(block => block.trim().length > 0);
}

type DiffOp =
  | { type: 'equal'; original: string; modified: string }
  | { type: 'remove'; original: string }
  | { type: 'add'; modified: string };

function normalizeForCompare(block: string): string {
  return block
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim();
}

function computeBlockOps(before: string[], after: string[]): DiffOp[] {
  const m = before.length;
  const n = after.length;
  if (m === 0) return after.map(modified => ({ type: 'add', modified }));
  if (n === 0) return before.map(original => ({ type: 'remove', original }));

  const aKeys = before.map(normalizeForCompare);
  const bKeys = after.map(normalizeForCompare);

  if (m * n > MAX_LCS_CELLS) {
    const joinedBefore = before.join('\n\n');
    const joinedAfter = after.join('\n\n');
    if (normalizeForCompare(joinedBefore) === normalizeForCompare(joinedAfter)) {
      return [{ type: 'equal', original: joinedBefore, modified: joinedAfter }];
    }
    return [
      { type: 'remove', original: joinedBefore },
      { type: 'add', modified: joinedAfter },
    ];
  }

  // LCS DP table stored flat in Uint32Array for speed and low memory.
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (aKeys[i] === bKeys[j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aKeys[i] === bKeys[j]) {
      ops.push({ type: 'equal', original: before[i], modified: after[j] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      ops.push({ type: 'remove', original: before[i] });
      i += 1;
    } else {
      ops.push({ type: 'add', modified: after[j] });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ type: 'remove', original: before[i] });
    i += 1;
  }
  while (j < n) {
    ops.push({ type: 'add', modified: after[j] });
    j += 1;
  }

  return ops;
}

function isOnlyReferenceDefinitions(block: string): boolean {
  return block.split('\n').every(line => line.trim() === '' || isReferenceDefinition(line));
}

export function diffMarkdownDocuments(beforeText: string, afterText: string): MarkdownDiffResult {
  const beforeParsed = parseFrontmatter(beforeText);
  const afterParsed = parseFrontmatter(afterText);

  const beforeRefDefs = extractReferenceDefinitions(beforeParsed.body);
  const afterRefDefs = extractReferenceDefinitions(afterParsed.body);

  let fmBeforeStatus: MarkdownDiffStatus = 'unchanged';
  let fmAfterStatus: MarkdownDiffStatus = 'unchanged';
  const stats: MarkdownDiffStats = { added: 0, removed: 0, changed: 0, unchanged: 0 };

  if (beforeParsed.frontmatter && afterParsed.frontmatter) {
    if (normalizeForCompare(beforeParsed.frontmatter.raw) !== normalizeForCompare(afterParsed.frontmatter.raw)) {
      fmBeforeStatus = 'changed';
      fmAfterStatus = 'changed';
      stats.changed += 1;
    } else {
      stats.unchanged += 1;
    }
  } else if (beforeParsed.frontmatter) {
    fmBeforeStatus = 'removed';
    stats.removed += 1;
  } else if (afterParsed.frontmatter) {
    fmAfterStatus = 'added';
    stats.added += 1;
  }

  const beforeBlocks = splitMarkdownBlocks(beforeParsed.body).filter(block => !isOnlyReferenceDefinitions(block));
  const afterBlocks = splitMarkdownBlocks(afterParsed.body).filter(block => !isOnlyReferenceDefinitions(block));
  const ops = computeBlockOps(beforeBlocks, afterBlocks);

  const originalBlocks: MarkdownDiffBlock[] = [];
  const modifiedBlocks: MarkdownDiffBlock[] = [];
  const unifiedItems: MarkdownUnifiedItem[] = [];

  let cursor = 0;
  let seq = 0;
  while (cursor < ops.length) {
    const op = ops[cursor];
    if (op.type === 'equal') {
      originalBlocks.push({ id: `orig-${seq}`, markdown: op.original, status: 'unchanged' });
      modifiedBlocks.push({ id: `mod-${seq}`, markdown: op.modified, status: 'unchanged' });
      unifiedItems.push({ id: `uni-${seq}`, status: 'unchanged', markdown: op.modified });
      stats.unchanged += 1;
      seq += 1;
      cursor += 1;
      continue;
    }

    // Group adjacent remove/add runs so paired replacements become "changed".
    const removedRun: string[] = [];
    const addedRun: string[] = [];
    while (cursor < ops.length && ops[cursor].type !== 'equal') {
      const current = ops[cursor];
      if (current.type === 'remove') removedRun.push(current.original);
      else if (current.type === 'add') addedRun.push(current.modified);
      cursor += 1;
    }

    const paired = Math.min(removedRun.length, addedRun.length);
    for (let k = 0; k < paired; k += 1) {
      originalBlocks.push({ id: `orig-${seq}`, markdown: removedRun[k], status: 'changed' });
      modifiedBlocks.push({ id: `mod-${seq}`, markdown: addedRun[k], status: 'changed' });
      unifiedItems.push({
        id: `uni-${seq}`,
        status: 'changed',
        originalMarkdown: removedRun[k],
        modifiedMarkdown: addedRun[k],
      });
      stats.changed += 1;
      seq += 1;
    }
    for (let k = paired; k < removedRun.length; k += 1) {
      originalBlocks.push({ id: `orig-${seq}`, markdown: removedRun[k], status: 'removed' });
      unifiedItems.push({ id: `uni-${seq}`, status: 'removed', markdown: removedRun[k] });
      stats.removed += 1;
      seq += 1;
    }
    for (let k = paired; k < addedRun.length; k += 1) {
      modifiedBlocks.push({ id: `mod-${seq}`, markdown: addedRun[k], status: 'added' });
      unifiedItems.push({ id: `uni-${seq}`, status: 'added', markdown: addedRun[k] });
      stats.added += 1;
      seq += 1;
    }
  }

  let unifiedFrontmatter: MarkdownUnifiedFrontmatter | null = null;
  if (beforeParsed.frontmatter && afterParsed.frontmatter) {
    unifiedFrontmatter = fmBeforeStatus === 'changed'
      ? { status: 'changed', original: beforeParsed.frontmatter, modified: afterParsed.frontmatter }
      : { status: 'unchanged', modified: afterParsed.frontmatter };
  } else if (beforeParsed.frontmatter) {
    unifiedFrontmatter = { status: 'removed', original: beforeParsed.frontmatter };
  } else if (afterParsed.frontmatter) {
    unifiedFrontmatter = { status: 'added', modified: afterParsed.frontmatter };
  }

  return {
    original: {
      frontmatter: beforeParsed.frontmatter ? { ...beforeParsed.frontmatter, status: fmBeforeStatus } : null,
      blocks: originalBlocks,
      referenceDefs: beforeRefDefs,
    },
    modified: {
      frontmatter: afterParsed.frontmatter ? { ...afterParsed.frontmatter, status: fmAfterStatus } : null,
      blocks: modifiedBlocks,
      referenceDefs: afterRefDefs,
    },
    unified: {
      frontmatter: unifiedFrontmatter,
      items: unifiedItems,
      originalRefDefs: beforeRefDefs,
      modifiedRefDefs: afterRefDefs,
    },
    stats,
  };
}

export function buildUnifiedDisplayEntries(
  items: MarkdownUnifiedItem[],
  collapseContext: boolean,
  expandedGroups: ReadonlySet<string>,
  contextRadius = 1,
): { entries: MarkdownUnifiedDisplayEntry[]; hasCollapsible: boolean } {
  const changeIndices: number[] = [];
  items.forEach((item, index) => {
    if (item.status !== 'unchanged') changeIndices.push(index);
  });

  if (!changeIndices.length) {
    return { entries: items.map(item => ({ kind: 'item', item })), hasCollapsible: false };
  }

  const visible = new Uint8Array(items.length);
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(items.length - 1, idx + contextRadius);
    for (let k = start; k <= end; k += 1) visible[k] = 1;
  }

  let hasCollapsible = false;
  const entries: MarkdownUnifiedDisplayEntry[] = [];
  let i = 0;
  while (i < items.length) {
    if (visible[i] === 1) {
      entries.push({ kind: 'item', item: items[i] });
      i += 1;
      continue;
    }
    const start = i;
    while (i < items.length && visible[i] === 0) i += 1;
    const run = items.slice(start, i) as Extract<MarkdownUnifiedItem, { status: 'unchanged' }>[];
    if (run.length < 2) {
      for (const item of run) entries.push({ kind: 'item', item });
    } else {
      hasCollapsible = true;
      const groupId = `fold-${run[0].id}`;
      if (collapseContext && !expandedGroups.has(groupId)) {
        entries.push({ kind: 'collapsed', id: groupId, items: run });
      } else {
        for (const item of run) entries.push({ kind: 'item', item });
      }
    }
  }

  return { entries, hasCollapsible };
}
