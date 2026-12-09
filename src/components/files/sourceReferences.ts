import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { isImageFile } from './imagePreview';
import { invalidPath, moduleFiles, parentDirectory, resolveProjectPath, type FileReference } from './referencePaths';

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];
interface SourceReference { from: number; to: number; target: FileReference; imageFiles?: string[] }

function relativeTarget(file: string, specifier: string) {
  return specifier.startsWith('@/')
    ? resolveProjectPath('src', specifier.slice(2))
    : resolveProjectPath(parentDirectory(file), specifier);
}

function importTarget(file: string, raw: string): FileReference | null {
  const specifier = raw.split(/[?#]/, 1)[0];
  if (/^(?:@\/|\.\.?\/)/.test(specifier)) {
    const path = relativeTarget(file, specifier);
    return path ? moduleFiles(path, specifier.endsWith('/')) : null;
  }
  const match = /^((?:@[\w.-]+\/)?[\w][\w.-]*)(?:\/(.+))?$/.exec(specifier);
  if (!match) return null;
  const [, name, subpath = ''] = match;
  if (subpath && (invalidPath.test(subpath) || subpath.split('/').some(part => !part || part === '.' || part === '..'))) return null;
  return { name, subpath };
}

function imageTargets(file: string, raw: string): string[] {
  let specifier: string;
  try { specifier = decodeURIComponent(raw.split(/[?#]/, 1)[0]); }
  catch { return []; }
  if (specifier.startsWith('~@/')) specifier = specifier.slice(1);
  if (!isImageFile(specifier) || specifier.startsWith('//') || invalidPath.test(specifier)) return [];
  if (specifier.startsWith('/')) {
    const path = resolveProjectPath('', specifier.slice(1));
    return path ? [`public/${path}`, path] : [];
  }
  const path = relativeTarget(file, specifier);
  return path ? [path] : [];
}

function moduleSpecifier(node: SyntaxNode) {
  const parent = node.parent;
  if (!parent) return null;
  if (node.name === 'String' && (parent.name === 'ImportDeclaration' || parent.name === 'DynamicImport' || parent.name === 'ExportDeclaration' && parent.getChild('from'))) {
    return node;
  }
  if (node.name !== 'VariableDefinition') return null;
  const declaration = parent.name === 'ImportGroup' ? parent.parent : parent;
  return declaration?.name === 'ImportDeclaration' ? declaration.getChild('String') : null;
}

function isImageSource(node: SyntaxNode, state: EditorState) {
  const attribute = node.parent;
  const tag = attribute?.parent;
  if (!attribute || !tag) return false;
  if (node.name === 'AttributeValue' || node.name === 'UnquotedAttributeValue') {
    const key = attribute.getChild('AttributeName');
    const name = tag.getChild('TagName');
    return key && name && state.sliceDoc(key.from, key.to).toLowerCase() === 'src' && state.sliceDoc(name.from, name.to).toLowerCase() === 'img';
  }
  if (node.name === 'JSXAttributeValue') {
    const key = attribute.getChild('JSXIdentifier');
    const name = tag.getChild('JSXBuiltin');
    return key && name && state.sliceDoc(key.from, key.to) === 'src' && state.sliceDoc(name.from, name.to) === 'img';
  }
  return false;
}

function literal(node: SyntaxNode, state: EditorState) {
  const text = state.sliceDoc(node.from, node.to);
  const quoted = text.startsWith('"') || text.startsWith("'");
  if (quoted && (text.length < 2 || text.at(-1) !== text[0])) return null;
  const trim = Number(quoted);
  return { from: node.from + trim, to: node.to - trim, value: text.slice(trim, text.length - trim) };
}

export function sourceReferenceAt(file: string, state: EditorState, position: number, side: -1 | 1 = 1): SourceReference | null {
  const parsed = syntaxTree(state);
  const tree = position < parsed.length ? parsed : ensureSyntaxTree(state, Math.min(position + 1, state.doc.length), 25) ?? parsed;
  for (let node: SyntaxNode | null = tree.resolveInner(position, side); node; node = node.parent) {
    if (isImageSource(node, state)) {
      const path = literal(node, state);
      if (!path || position < path.from || position > path.to) return null;
      const files = imageTargets(file, path.value);
      return files.length ? { from: path.from, to: path.to, target: files, imageFiles: files } : null;
    }
    const specifier = moduleSpecifier(node);
    if (specifier) {
      const path = literal(specifier, state);
      if (!path || (node.name === 'String' && (position < path.from || position > path.to))) return null;
      const target = importTarget(file, path.value);
      if (target) return { from: node.name === 'String' ? path.from : node.from, to: node.name === 'String' ? path.to : node.to, target };
    }
  }
  return null;
}
