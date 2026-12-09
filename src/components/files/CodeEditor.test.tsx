// @vitest-environment happy-dom
import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { activateHover, EditorView } from '@codemirror/view';
import { Window as TestWindow } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { project } from '../../services/project';
import { DocumentScope } from '../DocumentScope';
import CodeEditor from './CodeEditor';

it('从 Vue 编辑器跳转 import，悬停预览图片并从右键菜单定位文件', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const repository = 'X:/QA/project';
  const content = `<template><img src="../assets/contact.png" /></template>
<script>import config from '../utils/config';</script>`;
  const dataUrl = 'data:image/png;base64,AA==';
  const read = vi.spyOn(project, 'readFile').mockResolvedValue({
    content: null, revision: 'image', bom: false, lineEnding: 'lf', reason: null,
    image: { mime: 'image/png', dataUrl, size: 1 },
  });
  const reveal = vi.spyOn(project, 'revealEntry').mockResolvedValue();
  const follow = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const popup = new TestWindow();
  const editorDocument = popup.document as unknown as Document;
  // A CodeMirror node created by the opener keeps its original realm when adopted.
  Object.defineProperty(popup, 'Node', { value: class PopupNode extends popup.Node {} });
  const preventNativeMenu = (event: MouseEvent) => event.preventDefault();
  editorDocument.addEventListener('contextmenu', preventNativeMenu, true);
  try {
    await act(async () => root.render(createPortal(<DocumentScope.Provider value={editorDocument}>
      <CodeEditor repository={repository} file="src/pages/View.vue" content={content}
        readOnly={false} onChange={vi.fn()} onSave={vi.fn()} onFollow={follow} />
    </DocumentScope.Provider>, editorDocument.body)));
    await act(async () => { await vi.dynamicImportSettled(); });
    const view = EditorView.findFromDOM(editorDocument.querySelector('.cm-editor')!)!;
    const coords = vi.spyOn(view, 'posAtCoords').mockReturnValue(content.indexOf('../utils/config') + 4);
    await act(async () => {
      view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    expect(follow).toHaveBeenCalledWith(expect.arrayContaining(['src/utils/config.js', 'src/utils/config.ts']));

    const imagePosition = content.indexOf('../assets/contact.png') + 4;
    coords.mockReturnValue(imagePosition);
    await act(async () => { activateHover(view, imagePosition, 1); });
    expect(read).toHaveBeenCalledWith(repository, 'src/assets/contact.png');
    const image = editorDocument.querySelector<HTMLImageElement>('.editor-image-preview img');
    expect(image?.getAttribute('src')).toBe(dataUrl);

    const menu = () => editorDocument.querySelector('[aria-label="图片引用操作"]');
    const openMenu = (target: EventTarget) => act(async () => {
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    for (const target of [view.contentDOM, image!]) {
      await openMenu(target);
      const action = menu()?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      expect(action?.textContent).toBe('打开文件所在位置');
      await act(async () => { action?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
      expect(menu()).not.toBeNull();
      await act(async () => { action?.click(); });
      expect(reveal).toHaveBeenLastCalledWith(repository, 'src/assets/contact.png');
    }
    expect(reveal).toHaveBeenCalledTimes(2);

    await openMenu(view.contentDOM);
    await act(async () => { view.contentDOM.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    expect(menu()).toBeNull();

    await openMenu(view.contentDOM);
    expect(menu()?.classList.contains('context-menu--compact')).toBe(true);
    await act(async () => { view.scrollDOM.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 70 })); });
    expect(menu()).toBeNull();

    await openMenu(view.contentDOM);
    await act(async () => { view.scrollDOM.dispatchEvent(new Event('scroll')); });
    expect(menu()).toBeNull();

    const otherControl = editorDocument.createElement('button');
    editorDocument.body.append(otherControl);
    await openMenu(view.contentDOM);
    await act(async () => { otherControl.focus(); });
    expect(menu()).toBeNull();
    expect(editorDocument.activeElement).toBe(otherControl);
  } finally {
    editorDocument.removeEventListener('contextmenu', preventNativeMenu, true);
    await act(async () => root.unmount());
    await popup.happyDOM.close();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
