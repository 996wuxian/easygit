import { html } from '@codemirror/lang-html';
import { Prec, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

const language = html({ selfClosingTags: true });
type SyntaxNode = ReturnType<typeof language.language.parser.parse>['topNode'];
interface ComponentLink { from: number; to: number; files: string[] }

function componentFiles(file: string, specifier: string): string[] {
  if (!/^(?:@\/|\.\.?\/)/.test(specifier) || /[\\:\x00-\x1f?#]/.test(specifier)) return [];
  const alias = specifier.startsWith('@/');
  const parts = alias ? ['src'] : file.split('/').slice(0, -1);
  for (const part of (alias ? specifier.slice(2) : specifier).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return [];
      parts.pop();
    } else parts.push(part);
  }
  const last = parts.at(-1);
  if (!last) return [];
  const path = parts.join('/');
  if (specifier.endsWith('/')) return [`${path}/index.vue`];
  if (/\.vue$/i.test(last)) return [path];
  if (last.includes('.')) return [];
  return [`${path}.vue`, `${path}/index.vue`];
}

const componentName = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()).replace(/^[A-Z]/, letter => letter.toLowerCase());

export function vueComponentLinks(file: string, source: string): ComponentLink[] {
  const tree = language.language.parser.parse(source);
  const links: ComponentLink[] = [];
  const components = new Map<string, string[]>();
  const text = (node: SyntaxNode) => source.slice(node.from, node.to);
  const literal = (node: SyntaxNode) => text(node).replace(/^(['"])(.*)\1$/, '$2');
  const tag = (node: SyntaxNode) => node.getChild('OpenTag')?.getChild('TagName');

  for (const element of tree.topNode.getChildren('Element')) {
    const name = tag(element);
    const script = element.getChild('Script');
    if (!name || text(name) !== 'script' || !script) continue;
    const setup = element.getChild('OpenTag')?.getChildren('Attribute').some(attribute => {
      const key = attribute.getChild('AttributeName');
      return key && text(key) === 'setup';
    });
    const imports = new Map<string, string[]>();
    for (const statement of script.getChildren('ImportDeclaration')) {
      const path = statement.getChild('String');
      if (!path || !statement.getChild('from') || statement.getChild('type')) continue;
      const files = componentFiles(file, literal(path));
      if (!files.length) continue;
      links.push({ from: path.from + 1, to: path.to - 1, files });
      const bindings = [...statement.getChildren('VariableDefinition'), ...statement.getChildren('ImportGroup').flatMap(group => group.getChildren('VariableDefinition'))];
      for (const binding of bindings) {
        imports.set(text(binding), files);
        links.push({ from: binding.from, to: binding.to, files });
      }
    }
    if (setup) for (const [binding, files] of imports) components.set(componentName(binding), files);
    for (const statement of script.getChildren('ExportDeclaration')) {
      if (!statement.getChild('default')) continue;
      const options = statement.getChild('ObjectExpression') ?? statement.getChild('CallExpression')?.getChild('ArgList')?.getChild('ObjectExpression');
      for (const property of options?.getChildren('Property') ?? []) {
        const key = property.firstChild;
        if (!key || literal(key) !== 'components') continue;
        for (const registration of property.getChild('ObjectExpression')?.getChildren('Property') ?? []) {
          const alias = registration.firstChild;
          if (!alias || !['PropertyDefinition', 'String'].includes(alias.name)) continue;
          const binding = registration.getChild('VariableName') ?? (!registration.getChild(':') && alias);
          const files = binding && imports.get(text(binding));
          if (files) components.set(componentName(literal(alias)), files);
        }
      }
    }
  }

  for (const element of tree.topNode.getChildren('Element')) {
    const name = tag(element);
    if (!name || text(name) !== 'template') continue;
    element.cursor().iterate(node => {
      if (node.name !== 'TagName' || node.from === name.from) return;
      const files = components.get(componentName(source.slice(node.from, node.to)));
      if (files) links.push({ from: node.from, to: node.to, files });
    });
  }
  return links;
}

export function vueNavigation(file: string, follow: (files: string[]) => void) {
  let parsedDocument: Text | undefined;
  let links: ComponentLink[] = [];
  return [language, Prec.high(EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return false;
      if (!(event.target instanceof Node) || !view.contentDOM.contains(event.target)) return false;
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (position === null) return false;
      if (parsedDocument !== view.state.doc) {
        parsedDocument = view.state.doc;
        links = vueComponentLinks(file, parsedDocument.toString());
      }
      const link = links.find(({ from, to }) => position >= from && position <= to);
      if (!link) return false;
      follow(link.files);
      return true;
    },
  }))];
}
