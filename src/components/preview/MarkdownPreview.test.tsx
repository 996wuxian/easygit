// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRepository, git, type GitFile } from '../../services/git';
import { DiffPanel } from '../diff/DiffPanel';
import { FileContent } from '../files/FileContent';
import MarkdownPreview from './MarkdownPreview';
import { highlightCode, normalizeLanguage } from './codeHighlight';
import { buildUnifiedDisplayEntries, diffMarkdownDocuments, parseFrontmatter } from './markdownDiff';

let host: HTMLDivElement;
let root: Root;

const encoder = new TextEncoder();
const toBuffer = (value: string) => {
  const bytes = encoder.encode(value);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('代码块语法高亮', () => {
  it('识别常用语言别名并保持原始文本完整', () => {
    expect(normalizeLanguage('language-tsx')).toEqual({ id: 'ts', label: 'TSX' });
    expect(normalizeLanguage('rs')).toEqual({ id: 'rust', label: 'Rust' });

    const code = 'export async function load(name: string) {\n  // comment\n  return 42;\n}';
    const tokens = highlightCode(code, 'ts');
    expect(tokens.map(token => token.value).join('')).toBe(code);
    expect(tokens.some(token => token.type === 'keyword' && token.value === 'export')).toBe(true);
    expect(tokens.some(token => token.type === 'comment' && token.value.includes('comment'))).toBe(true);
    expect(tokens.some(token => token.type === 'number' && token.value === '42')).toBe(true);
  });

  it('支持 HTML 标签、Diff 增删与超长代码安全降级', () => {
    const html = '<div class="card">Hello</div>';
    const htmlTokens = highlightCode(html, 'html');
    expect(htmlTokens.map(token => token.value).join('')).toBe(html);
    expect(htmlTokens.some(token => token.type === 'tag' && token.value === 'div')).toBe(true);
    expect(htmlTokens.some(token => token.type === 'attr' && token.value === 'class')).toBe(true);

    const diffTokens = highlightCode('+added\n-removed\n@@ -1 +1 @@', 'diff');
    expect(diffTokens.some(token => token.type === 'added')).toBe(true);
    expect(diffTokens.some(token => token.type === 'removed')).toBe(true);
    expect(diffTokens.some(token => token.type === 'meta')).toBe(true);

    const huge = 'const x = 1;\n'.repeat(6000);
    expect(highlightCode(huge, 'ts')).toEqual([{ type: 'plain', value: huge }]);
  });
});

describe('Markdown 块级差异与 Frontmatter', () => {
  it('解析 Frontmatter 并准确识别修改、新增与删除块', () => {
    const before = [
      '---',
      'title: 旧标题',
      'author: wuxian',
      '---',
      '',
      '# 文档标题',
      '',
      '原始段落内容。',
      '',
      '待删除的说明段落。',
    ].join('\n');

    const after = [
      '---',
      'title: 新标题',
      'author: wuxian',
      '---',
      '',
      '# 文档标题',
      '',
      '修改后的段落内容。',
      '',
      '```ts',
      'const added = true;',
      '```',
      '',
      '额外新增的一段。',
    ].join('\n');

    const parsed = parseFrontmatter(before);
    expect(parsed.frontmatter?.entries).toEqual([
      { key: 'title', value: '旧标题' },
      { key: 'author', value: 'wuxian' },
    ]);

    const diff = diffMarkdownDocuments(before, after);
    expect(diff.original.frontmatter?.status).toBe('changed');
    expect(diff.modified.frontmatter?.status).toBe('changed');
    expect(diff.stats.changed).toBeGreaterThanOrEqual(2);
    expect(diff.stats.added).toBeGreaterThanOrEqual(1);
    expect(diff.original.blocks.some(block => block.status === 'unchanged' && block.markdown.includes('# 文档标题'))).toBe(true);
    expect(diff.modified.blocks.some(block => block.status === 'added' && block.markdown.includes('额外新增的一段'))).toBe(true);
    expect(diff.unified.frontmatter?.status).toBe('changed');
    expect(diff.unified.items.some(item => item.status === 'changed')).toBe(true);
    expect(diff.unified.items.some(item => item.status === 'added')).toBe(true);
  });

  it('在长文档统一差异中自动折叠多段未改动上下文并支持按组展开', () => {
    const unchanged = Array.from({ length: 6 }, (_, i) => `段落 ${i + 1}`).join('\n\n');
    const diff = diffMarkdownDocuments(unchanged, `${unchanged}\n\n新增末尾段落`);
    const collapsed = buildUnifiedDisplayEntries(diff.unified.items, true, new Set());
    expect(collapsed.hasCollapsible).toBe(true);
    const foldEntry = collapsed.entries.find(entry => entry.kind === 'collapsed');
    expect(foldEntry?.kind).toBe('collapsed');
    if (foldEntry?.kind === 'collapsed') {
      expect(foldEntry.items.length).toBe(5);
      const expanded = buildUnifiedDisplayEntries(diff.unified.items, true, new Set([foldEntry.id]));
      expect(expanded.entries.some(entry => entry.kind === 'collapsed')).toBe(false);
    }
  });
});

describe('Markdown 预览渲染与编辑器分屏', () => {
  it('渲染 Frontmatter、高亮代码块、GFM Alert、表格与安全链接', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const sample = [
      '---',
      'title: 架构说明',
      'status: draft',
      '---',
      '',
      '# 总览',
      '',
      '> [!TIP]',
      '> 这是提示内容，包含 `inlineCode` 与 [官方文档](https://example.com)。',
      '',
      '```ts',
      'const value = 123;',
      '```',
      '',
      '| 字段 | 说明 |',
      '| --- | --- |',
      '| name | 名称 |',
      '',
      '![架构图](docs/arch.png)',
      '',
      '- [x] 已完成事项',
      '',
      '<script>alert(1)</script>',
    ].join('\n');

    await act(async () => root.render(<MarkdownPreview text={sample} variant="document" />));

    expect(host.querySelector('.md-frontmatter')).not.toBeNull();
    expect(host.querySelector('.md-frontmatter')?.textContent).toContain('架构说明');
    expect(host.querySelector('.md-alert--tip')).not.toBeNull();
    expect(host.querySelector('.md-alert-title')?.textContent).toContain('提示');
    expect(host.querySelector('.md-inline-code')?.textContent).toBe('inlineCode');
    expect(host.querySelector('.md-link')?.getAttribute('data-href')).toBe('https://example.com');
    expect(host.querySelector('.md-code-lang')?.textContent).toBe('TypeScript');
    expect(host.querySelector('.md-tok-keyword')?.textContent).toBe('const');
    expect(host.querySelector('.md-table-wrap table')).not.toBeNull();
    expect(host.querySelector('.md-image-placeholder')?.textContent).toContain('架构图');
    expect(host.querySelector('.md-task-checkbox')).not.toBeNull();
    expect(host.querySelector('script')).toBeNull();

    const copyButton = host.querySelector<HTMLButtonElement>('.md-code-copy')!;
    await act(async () => copyButton.click());
    expect(writeText).toHaveBeenCalledWith('const value = 123;');
    expect(copyButton.textContent).toContain('已复制');
  });

  it('在代码差异中默认以单栏统一差异呈现 Markdown，支持折叠展开与切换左右对照', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:md-preview');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const prefix = ['# 标题', '第一段未改动', '第二段未改动', '第三段未改动', '第四段未改动'].join('\n\n');
    vi.spyOn(git, 'fileMedia').mockImplementation(async (_path, _file, _staged, original) =>
      toBuffer(original ? `${prefix}\n\n旧内容` : `${prefix}\n\n新内容\n\n新增说明`));
    vi.spyOn(git, 'diff').mockResolvedValue('@@ -1,3 +1,5 @@\n # 标题\n-\n-旧内容\n+\n+新内容\n+\n+新增说明\n');
    vi.spyOn(git, 'blame').mockResolvedValue({ original: null, modified: null });

    const file: GitFile = {
      path: 'README.md', oldPath: null, indexStatus: ' ', worktreeStatus: 'M',
      staged: false, unstaged: true, untracked: false, conflicted: false,
    };
    const snapshot = { ...emptyRepository(), path: 'X:/QA/project', head: 'head1', files: [file] };
    const actions = { busy: false, onStage: vi.fn(), onUnstage: vi.fn(), onDiscard: vi.fn(), onResolveConflict: vi.fn(), onDiscardBlock: vi.fn() };

    await act(async () => root.render(
      <DiffPanel {...actions} snapshot={snapshot} selected="README.md" staged={false} onStagedChange={vi.fn()} notify={vi.fn()} />,
    ));
    // Allow lazy MarkdownPreview and Blob.text() promises to settle.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // 默认单栏统一视图
    expect(host.querySelector('.media-diff--markdown-unified')).not.toBeNull();
    expect(host.querySelector('.md-diff-pair')).not.toBeNull();
    expect(host.querySelectorAll('.md-diff-block--added').length).toBeGreaterThanOrEqual(2);
    expect(host.querySelector('.media-md-pill--added')?.textContent).toContain('+1');

    // 自动折叠长段未改动上下文，并可展开
    const foldBtn = host.querySelector<HTMLButtonElement>('.md-diff-fold')!;
    expect(foldBtn).not.toBeNull();
    expect(foldBtn.textContent).toContain('未改动内容');
    await act(async () => foldBtn.click());
    expect(host.querySelector('.md-diff-fold')).toBeNull();

    // 切换到左右对照模式
    const splitBtn = [...host.querySelectorAll('.media-md-layout-switch button')].find(btn => btn.textContent === '左右') as HTMLButtonElement;
    await act(async () => splitBtn.click());
    expect(host.querySelector('.media-diff--markdown-split')).not.toBeNull();
    expect(host.querySelectorAll('.media-md-split-grid .media-version--markdown')).toHaveLength(2);

    // 切换到源码差异与返回文档预览
    const switchBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('查看源码差异'))!;
    await act(async () => switchBtn.click());
    expect([...host.querySelectorAll('button')].some(btn => btn.textContent?.includes('返回文档预览'))).toBe(true);
  });

  it('在项目文件编辑器中支持 Markdown 预览、分屏与源码三模式切换', async () => {
    const doc = {
      repository: 'repo',
      file: 'docs/guide.md',
      key: 1,
      draft: '# 指南\n\n正文段落',
      original: { content: '# 指南\n\n正文段落', lineEnding: 'lf' as const, bom: false, revision: 'r1', reason: null },
    };

    await act(async () => root.render(
      <FileContent doc={doc} readOnly={false} onChange={vi.fn()} onSave={vi.fn()} onFollow={vi.fn()} />,
    ));
    await act(async () => { await Promise.resolve(); });

    const buttons = [...host.querySelectorAll('.file-view-mode button')];
    expect(buttons.map(btn => btn.textContent)).toEqual(['预览', '分屏', '源码']);
    expect(host.querySelector('.markdown-preview--document')).not.toBeNull();

    const splitBtn = buttons.find(btn => btn.textContent === '分屏') as HTMLButtonElement;
    await act(async () => splitBtn.click());
    await act(async () => { await Promise.resolve(); });

    expect(host.querySelector('.file-markdown-split')).not.toBeNull();
    expect(host.querySelector('.markdown-preview--split')).not.toBeNull();
  });
});
