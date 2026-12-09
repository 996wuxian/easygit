import { Prec } from '@codemirror/state';
import { EditorView, hoverTooltip, repositionTooltips } from '@codemirror/view';
import { project } from '../../services/project';
import type { FileReference } from './referencePaths';
import { sourceReferenceAt } from './sourceReferences';

export function referenceAtMouse(view: EditorView, file: string, event: Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>) {
  if (!view.contentDOM.contains(event.target as Node | null)) return null;
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
  return position === null ? null : sourceReferenceAt(file, view.state, position) ?? sourceReferenceAt(file, view.state, position, -1);
}

async function readImage(repository: string, files: string[], current: () => boolean = () => true) {
  for (const file of files) {
    if (!current()) return null;
    try { return { file, result: await project.readFile(repository, file) }; }
    catch { /* Try the next project location. */ }
  }
  return null;
}

export async function revealImageReference(repository: string, files: string[]) {
  const file = files.length === 1 ? files[0] : (await readImage(repository, files))?.file;
  if (!file) throw new Error('找不到对应的图片文件。');
  await project.revealEntry(repository, file);
}

export type ImageReferenceMenu = { files: string[]; x: number; y: number };

export function editorReferences(file: string, repository: string, follow: (target: FileReference) => void, menu: (menu: ImageReferenceMenu) => void) {
  const navigation = Prec.high(EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return false;
      const link = referenceAtMouse(view, file, event);
      if (!link) return false;
      follow(link.target);
      return true;
    },
  }));

  const preview = hoverTooltip((view, position, side) => {
    const link = sourceReferenceAt(file, view.state, position, side);
    if (!link?.imageFiles) return null;
    const files = link.imageFiles;
    return {
      pos: link.from, end: link.to, above: true, arrow: true,
      create(editor) {
        const document = editor.dom.ownerDocument;
        const dom = document.createElement('div');
        dom.className = 'editor-image-preview';
        dom.textContent = '正在读取图片…';
        let active = true;
        let resolved: string | undefined;
        dom.addEventListener('contextmenu', event => {
          event.preventDefault();
          event.stopPropagation();
          menu({ files: resolved ? [resolved] : files, x: event.clientX, y: event.clientY });
        });
        return {
          dom,
          mount() {
            void readImage(repository, files, () => active).then(image => {
              if (!active) return;
              resolved = image?.file;
              if (!image?.result.image) {
                dom.textContent = image?.result.reason ?? '找不到对应的图片文件。';
              } else {
                const name = image.file.split('/').at(-1)!;
                const img = document.createElement('img');
                img.alt = name;
                img.title = image.file;
                img.addEventListener('load', () => { if (active) repositionTooltips(editor); });
                img.addEventListener('error', () => {
                  if (!active) return;
                  dom.textContent = '无法预览此图片。';
                  repositionTooltips(editor);
                });
                img.src = image.result.image.dataUrl;
                dom.replaceChildren(img);
              }
              repositionTooltips(editor);
            });
          },
          destroy() { active = false; },
        };
      },
    };
  }, { hideOnChange: true });

  return [navigation, preview];
}
