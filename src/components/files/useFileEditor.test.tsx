// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRepository } from '../../services/git';
import { confirmPendingChanges, hasPendingChanges } from '../../services/pendingChanges';
import { project, type ProjectText } from '../../services/project';
import { useFileEditor } from './useFileEditor';

const snapshot = { ...emptyRepository(), path: 'X:/QA/project', name: 'QA' };
const text: ProjectText = { content: 'line one\nline two\nline three\n', revision: 'one', bom: false, lineEnding: 'lf', reason: null };
let editor: ReturnType<typeof useFileEditor>;
let root: Root;
let host: HTMLDivElement;
const save = vi.fn<(path: string, file: string, revision: string, content: string) => Promise<ProjectText | null>>();
function Harness() { editor = useFileEditor(snapshot, save); return null; }

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(project, 'readFile').mockResolvedValue(text); save.mockReset();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('内容搜索的文件行列定位', () => {
  it('删除当前文件所在目录后清空编辑会话，不影响其他目录的文件', async () => {
    await act(async () => editor.open('src/a.ts'));
    await act(async () => editor.deleted(snapshot.path, 'src-other', true));
    expect(editor.document?.file).toBe('src/a.ts');
    await act(async () => editor.deleted(snapshot.path, 'src', true));
    expect(editor.document).toBeNull();
    expect(editor.dirty).toBe(false);
  });

  it('删除正在读取的文件后忽略迟到结果', async () => {
    let finish!: (result: ProjectText) => void;
    vi.mocked(project.readFile).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = editor.open('src/a.ts'); });
    await act(async () => editor.deleted(snapshot.path, 'src/a.ts', false));
    await act(async () => { finish(text); await opening; });
    expect(editor.document).toBeNull();
    expect(editor.loading).toBe(false);
  });

  it('首次打开携带行列，同一文件再次定位不重读也不重建编辑会话', async () => {
    await act(async () => editor.open('src/a.ts', { line: 2, column: 6, length: 3 }));
    const first = editor.document!;
    expect(first.target).toMatchObject({ line: 2, column: 6, length: 3 });
    await act(async () => editor.open('src/a.ts', { line: 3, column: 1, length: 4 }));
    expect(editor.document?.key).toBe(first.key);
    expect(editor.document?.target).toMatchObject({ line: 3, column: 1, length: 4 });
    expect(editor.document?.target?.request).not.toBe(first.target?.request);
    expect(project.readFile).toHaveBeenCalledTimes(1);
  });

  it('切换文件和在当前文件定位都保留草稿及原编辑会话', async () => {
    await act(async () => editor.open('src/a.ts'));
    await act(async () => editor.change('local draft'));
    const key = editor.document?.key;
    await act(async () => editor.open('src/a.ts', { line: 1, column: 1, length: 2 }));
    expect(editor.document?.draft).toBe('local draft'); expect(editor.confirming).toBe(false);
    await act(async () => editor.open('src/b.ts', { line: 2, column: 1, length: 2 }));
    expect(editor.document?.file).toBe('src/b.ts');
    expect(editor.confirming).toBe(false);
    expect(hasPendingChanges()).toBe(true);
    await act(async () => editor.open('src/a.ts'));
    expect(editor.document?.file).toBe('src/a.ts'); expect(editor.document?.draft).toBe('local draft');
    expect(editor.document?.key).toBe(key);
    expect(project.readFile).toHaveBeenCalledTimes(2);
  });

  it('保存过程中点击搜索结果不会使保存版本失效', async () => {
    await act(async () => editor.open('src/a.ts'));
    await act(async () => editor.change('saved draft'));
    let finish!: (saved: ProjectText) => void;
    save.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    let saving!: Promise<boolean>;
    await act(async () => { saving = editor.save(); });
    await act(async () => editor.open('src/a.ts', { line: 2, column: 1, length: 2 }));
    expect(editor.document?.target).toBeUndefined();
    await act(async () => { finish({ ...text, content: 'saved draft', revision: 'saved' }); expect(await saving).toBe(true); });
    expect(editor.dirty).toBe(false); expect(editor.document?.original.revision).toBe('saved');
  });

  it('混合换行只读文件会保留展示内容，且禁止编辑与保存', async () => {
    const mixed: ProjectText = {
      content: 'first\nsecond\n',
      revision: 'mixed-rev',
      bom: false,
      lineEnding: 'mixed',
      readOnly: true,
      reason: '文件包含混合换行，当前仅供只读查看，请使用外部编辑器修改以保留格式。',
    };
    vi.mocked(project.readFile).mockResolvedValueOnce(mixed);
    await act(async () => editor.open('index.html'));
    expect(editor.document?.draft).toBe('first\nsecond\n');
    expect(editor.document?.original.readOnly).toBe(true);
    await act(async () => editor.change('mutated'));
    expect(editor.document?.draft).toBe('first\nsecond\n');
    expect(editor.dirty).toBe(false);
    await act(async () => { expect(await editor.save()).toBe(false); });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('多个打开文件', () => {
  it('关闭未保存的后台文件时，只处理该文件并返回先前活动文件', async () => {
    await act(async () => editor.open('src/a.vue'));
    await act(async () => editor.change('draft a'));
    await act(async () => editor.open('src/b.vue'));
    await act(async () => editor.change('draft b'));
    let closing!: Promise<void>;
    await act(async () => { closing = editor.closeFile('src/a.vue'); });
    expect(editor.document?.file).toBe('src/a.vue');
    expect(editor.confirming).toBe(true);
    await act(async () => { await editor.decide('cancel'); await closing; });
    expect(editor.documents.map(doc => doc.draft)).toEqual(['draft a', 'draft b']);
    expect(editor.document?.file).toBe('src/b.vue');
    await act(async () => { closing = editor.closeFile('src/a.vue'); });
    await act(async () => { await editor.decide('discard'); await closing; });
    expect(editor.documents.map(doc => doc.file)).toEqual(['src/b.vue']);
    expect(editor.document?.draft).toBe('draft b');
  });

  it('仓库操作依次确认全部草稿，并可取消剩余操作', async () => {
    await act(async () => editor.open('src/a.vue'));
    await act(async () => editor.change('draft a'));
    await act(async () => editor.open('src/b.vue'));
    await act(async () => editor.change('draft b'));
    let leaving!: Promise<boolean>;
    await act(async () => { leaving = confirmPendingChanges(); });
    expect(editor.document?.file).toBe('src/a.vue');
    save.mockResolvedValueOnce({ ...text, content: 'draft a', revision: 'saved' });
    await act(async () => { await editor.decide('save'); });
    expect(save).toHaveBeenCalledWith(snapshot.path, 'src/a.vue', 'one', 'draft a');
    expect(editor.document?.file).toBe('src/b.vue');
    await act(async () => { await editor.decide('cancel'); expect(await leaving).toBe(false); });
    expect(editor.document?.draft).toBe('draft b');
    expect(hasPendingChanges()).toBe(true);
  });

  it('优先打开存在的组件候选，忽略切换文件后的迟到读取', async () => {
    await act(async () => editor.open('src/page.vue'));
    const pageKey = editor.document!.key;
    vi.mocked(project.readFile).mockRejectedValueOnce(new Error('missing'));
    await act(async () => editor.openRelated(['src/card.vue', 'src/card/index.vue'], pageKey, vi.fn()));
    expect(editor.document?.file).toBe('src/card/index.vue');
    await act(async () => editor.open('src/page.vue'));
    let finish!: (result: ProjectText) => void;
    vi.mocked(project.readFile).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening: Promise<void> | undefined;
    await act(async () => { opening = editor.openRelated(['src/slow.vue'], pageKey, vi.fn()); });
    await act(async () => editor.open('src/card/index.vue'));
    await act(async () => { finish(text); await opening; });
    expect(editor.document?.file).toBe('src/card/index.vue');
    expect(editor.documents.map(doc => doc.file)).toEqual(['src/page.vue', 'src/card/index.vue']);
  });

  it('解析已安装依赖的导入入口，并保留原文件的草稿', async () => {
    await act(async () => editor.open('src/pages/page.vue'));
    await act(async () => editor.change('draft'));
    vi.mocked(project.readFile).mockImplementation(async (_repository, file) => {
      if (file === 'node_modules/@scope/package/package.json') {
        return { ...text, content: JSON.stringify({ exports: { './widget': { import: './lib/widget.mjs', default: './lib/widget.cjs' } } }) };
      }
      if (file === 'node_modules/@scope/package/lib/widget.mjs') return text;
      throw new Error('missing');
    });
    await act(async () => editor.openRelated({ name: '@scope/package', subpath: 'widget' }, editor.document!.key, vi.fn()));
    expect(editor.document?.file).toBe('node_modules/@scope/package/lib/widget.mjs');
    expect(editor.documents.find(doc => doc.file === 'src/pages/page.vue')?.draft).toBe('draft');
  });
});
