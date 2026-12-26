export type HighlightTokenType =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'number'
  | 'comment'
  | 'type'
  | 'function'
  | 'property'
  | 'variable'
  | 'tag'
  | 'attr'
  | 'operator'
  | 'punctuation'
  | 'meta'
  | 'added'
  | 'removed';

export interface HighlightToken {
  type: HighlightTokenType;
  value: string;
}

export interface LanguageInfo {
  id: string;
  label: string;
}

const MAX_HIGHLIGHT_CHARS = 60_000;

const LANGUAGE_MAP: Record<string, LanguageInfo> = {
  js: { id: 'js', label: 'JavaScript' },
  javascript: { id: 'js', label: 'JavaScript' },
  mjs: { id: 'js', label: 'JavaScript' },
  cjs: { id: 'js', label: 'JavaScript' },
  jsx: { id: 'js', label: 'JSX' },
  ts: { id: 'ts', label: 'TypeScript' },
  typescript: { id: 'ts', label: 'TypeScript' },
  mts: { id: 'ts', label: 'TypeScript' },
  cts: { id: 'ts', label: 'TypeScript' },
  tsx: { id: 'ts', label: 'TSX' },
  json: { id: 'json', label: 'JSON' },
  jsonc: { id: 'json', label: 'JSONC' },
  json5: { id: 'json', label: 'JSON5' },
  html: { id: 'markup', label: 'HTML' },
  htm: { id: 'markup', label: 'HTML' },
  xml: { id: 'markup', label: 'XML' },
  svg: { id: 'markup', label: 'SVG' },
  vue: { id: 'markup', label: 'Vue' },
  svelte: { id: 'markup', label: 'Svelte' },
  css: { id: 'css', label: 'CSS' },
  scss: { id: 'css', label: 'SCSS' },
  sass: { id: 'css', label: 'Sass' },
  less: { id: 'css', label: 'Less' },
  py: { id: 'python', label: 'Python' },
  python: { id: 'python', label: 'Python' },
  rs: { id: 'rust', label: 'Rust' },
  rust: { id: 'rust', label: 'Rust' },
  go: { id: 'go', label: 'Go' },
  golang: { id: 'go', label: 'Go' },
  c: { id: 'clike', label: 'C' },
  h: { id: 'clike', label: 'C' },
  cpp: { id: 'clike', label: 'C++' },
  cc: { id: 'clike', label: 'C++' },
  cxx: { id: 'clike', label: 'C++' },
  hpp: { id: 'clike', label: 'C++' },
  java: { id: 'clike', label: 'Java' },
  kt: { id: 'clike', label: 'Kotlin' },
  kotlin: { id: 'clike', label: 'Kotlin' },
  cs: { id: 'clike', label: 'C#' },
  csharp: { id: 'clike', label: 'C#' },
  swift: { id: 'clike', label: 'Swift' },
  dart: { id: 'clike', label: 'Dart' },
  sh: { id: 'shell', label: 'Shell' },
  bash: { id: 'shell', label: 'Bash' },
  zsh: { id: 'shell', label: 'Zsh' },
  shell: { id: 'shell', label: 'Shell' },
  console: { id: 'shell', label: 'Shell' },
  ps1: { id: 'shell', label: 'PowerShell' },
  powershell: { id: 'shell', label: 'PowerShell' },
  pwsh: { id: 'shell', label: 'PowerShell' },
  cmd: { id: 'shell', label: 'CMD' },
  bat: { id: 'shell', label: 'Batch' },
  yml: { id: 'yaml', label: 'YAML' },
  yaml: { id: 'yaml', label: 'YAML' },
  toml: { id: 'toml', label: 'TOML' },
  ini: { id: 'toml', label: 'INI' },
  env: { id: 'toml', label: 'ENV' },
  dotenv: { id: 'toml', label: 'ENV' },
  sql: { id: 'sql', label: 'SQL' },
  diff: { id: 'diff', label: 'Diff' },
  patch: { id: 'diff', label: 'Diff' },
  md: { id: 'markdown', label: 'Markdown' },
  markdown: { id: 'markdown', label: 'Markdown' },
  mdx: { id: 'markdown', label: 'MDX' },
  text: { id: 'plain', label: 'Text' },
  txt: { id: 'plain', label: 'Text' },
  plain: { id: 'plain', label: 'Text' },
};

export function normalizeLanguage(raw?: string): LanguageInfo {
  const cleaned = (raw ?? '').trim().replace(/^language-/i, '').split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!cleaned) return { id: 'plain', label: '' };
  return LANGUAGE_MAP[cleaned] ?? { id: 'plain', label: cleaned.toUpperCase() };
}

type TokenRule = {
  type: HighlightTokenType;
  pattern: RegExp;
};

const JS_KEYWORDS = 'as|async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|finally|for|from|function|get|if|implements|import|in|instanceof|interface|keyof|let|namespace|new|of|override|private|protected|public|readonly|return|satisfies|set|static|super|switch|this|throw|try|type|typeof|var|void|while|with|yield';
const JS_CONSTANTS = 'true|false|null|undefined|NaN|Infinity';
const PYTHON_KEYWORDS = 'and|as|assert|async|await|break|case|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|match|nonlocal|not|or|pass|raise|return|try|while|with|yield';
const PYTHON_CONSTANTS = 'True|False|None|self|cls';
const RUST_KEYWORDS = 'as|async|await|break|const|continue|crate|dyn|else|enum|extern|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|Self|static|struct|super|trait|type|unsafe|use|where|while';
const RUST_CONSTANTS = 'true|false|Some|None|Ok|Err';
const GO_KEYWORDS = 'break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var';
const GO_CONSTANTS = 'true|false|nil|iota';
const CLIKE_KEYWORDS = 'abstract|async|await|break|case|catch|class|const|continue|default|do|else|enum|explicit|export|extends|final|finally|for|goto|if|implements|import|in|inline|interface|internal|is|late|namespace|new|null|operator|out|override|package|private|protected|public|readonly|record|ref|return|sealed|sizeof|static|struct|super|switch|template|this|throw|throws|try|typedef|typename|using|var|virtual|void|volatile|while';
const CLIKE_CONSTANTS = 'true|false|null|nullptr|nil|NULL';
const SHELL_KEYWORDS = 'if|then|else|elif|fi|for|in|do|done|while|until|case|esac|function|return|export|local|readonly|unset|shift|exit|break|continue|set|source|alias|echo|printf|cd|pwd|ls|cp|mv|rm|mkdir|chmod|chown|grep|sed|awk|curl|git|npm|pnpm|yarn|npx|node|cargo|rustc|python|pip|docker|kubectl';
const SQL_KEYWORDS = 'SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|INDEX|VIEW|JOIN|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|ON|AS|AND|OR|NOT|IN|IS|NULL|LIKE|ILIKE|BETWEEN|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|DISTINCT|UNION|ALL|CASE|WHEN|THEN|ELSE|END|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|CONSTRAINT|UNIQUE|CHECK|EXISTS|COUNT|SUM|AVG|MIN|MAX|ASC|DESC|BEGIN|COMMIT|ROLLBACK|WITH';

function buildRuleSet(id: string): TokenRule[] {
  switch (id) {
    case 'js':
    case 'ts':
      return [
        { type: 'comment', pattern: /^\/\/[^\n]*/ },
        { type: 'comment', pattern: /^\/\*[\s\S]*?\*\// },
        { type: 'string', pattern: /^`(?:\\[\s\S]|[^`\\])*`/ },
        { type: 'string', pattern: /^"(?:\\.|[^"\\\n])*"/ },
        { type: 'string', pattern: /^'(?:\\.|[^'\\\n])*'/ },
        { type: 'meta', pattern: /^@[A-Za-z_$][\w$]*/ },
        { type: 'number', pattern: /^0[xX][\da-fA-F_]+n?|^0[bB][01_]+n?|^0[oO][0-7_]+n?|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?n?/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${JS_KEYWORDS})\\b`) },
        { type: 'number', pattern: new RegExp(`^(?:${JS_CONSTANTS})\\b`) },
        { type: 'type', pattern: /^[A-Z][A-Za-z0-9_$]*\b/ },
        { type: 'function', pattern: /^[a-z_$][\w$]*(?=\s*\()/ },
        { type: 'property', pattern: /^(?<=\.)[a-zA-Z_$][\w$]*/ },
        { type: 'operator', pattern: /^(?:===|!==|=>|<=|>=|&&|\|\||\?\?|\.\.\.|[=+\-*/%<>!&|^~?:])/ },
        { type: 'punctuation', pattern: /^[{}[\]().,;]/ },
      ];
    case 'json':
      return [
        { type: 'comment', pattern: /^\/\/[^\n]*|^\/\*[\s\S]*?\*\// },
        { type: 'property', pattern: /^"(?:\\.|[^"\\\n])*"(?=\s*:)/ },
        { type: 'string', pattern: /^"(?:\\.|[^"\\\n])*"/ },
        { type: 'number', pattern: /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/ },
        { type: 'keyword', pattern: /^(?:true|false|null)\b/ },
        { type: 'punctuation', pattern: /^[{}[\]:,]/ },
      ];
    case 'python':
      return [
        { type: 'comment', pattern: /^#[^\n]*/ },
        { type: 'string', pattern: /^(?:[rRbBfFuU]{0,2})(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/ },
        { type: 'meta', pattern: /^@[A-Za-z_][\w.]*/ },
        { type: 'number', pattern: /^0[xX][\da-fA-F_]+|^0[bB][01_]+|^0[oO][0-7_]+|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?j?/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${PYTHON_KEYWORDS})\\b`) },
        { type: 'number', pattern: new RegExp(`^(?:${PYTHON_CONSTANTS})\\b`) },
        { type: 'type', pattern: /^[A-Z][A-Za-z0-9_]*\b/ },
        { type: 'function', pattern: /^[a-z_][\w]*(?=\s*\()/ },
        { type: 'operator', pattern: /^(?:==|!=|<=|>=|\/\/|\*\*|->|:=|[=+\-*/%<>!&|^~:])/ },
        { type: 'punctuation', pattern: /^[{}[\]().,;]/ },
      ];
    case 'rust':
      return [
        { type: 'comment', pattern: /^\/\/[^\n]*|^\/\*[\s\S]*?\*\// },
        { type: 'meta', pattern: /^#!?\[[^\]]*\]/ },
        { type: 'string', pattern: /^r#*"[\s\S]*?"#*|^b?"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])'/ },
        { type: 'meta', pattern: /^'[a-zA-Z_][\w]*/ },
        { type: 'number', pattern: /^0[xX][\da-fA-F_]+|^0[bB][01_]+|^0[oO][0-7_]+|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?(?:[iu](?:8|16|32|64|128|size)|f(?:32|64))?/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${RUST_KEYWORDS})\\b`) },
        { type: 'number', pattern: new RegExp(`^(?:${RUST_CONSTANTS})\\b`) },
        { type: 'function', pattern: /^[a-z_][\w]*!(?=\s*[([{])|^[a-z_][\w]*(?=\s*\()/ },
        { type: 'type', pattern: /^(?:[A-Z][A-Za-z0-9_]*|u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64|bool|char|str)\b/ },
        { type: 'operator', pattern: /^(?:::\b|->|=>|\.\.=?|==|!=|<=|>=|&&|\|\||[=+\-*/%<>!&|^?:])/ },
        { type: 'punctuation', pattern: /^[{}[\]().,;]/ },
      ];
    case 'go':
      return [
        { type: 'comment', pattern: /^\/\/[^\n]*|^\/\*[\s\S]*?\*\// },
        { type: 'string', pattern: /^`[\s\S]*?`|^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'/ },
        { type: 'number', pattern: /^0[xX][\da-fA-F_]+|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${GO_KEYWORDS})\\b`) },
        { type: 'number', pattern: new RegExp(`^(?:${GO_CONSTANTS})\\b`) },
        { type: 'type', pattern: /^(?:bool|byte|complex64|complex128|error|float32|float64|int|int8|int16|int32|int64|rune|string|uint|uint8|uint16|uint32|uint64|uintptr|any|[A-Z][A-Za-z0-9_]*)\b/ },
        { type: 'function', pattern: /^[a-zA-Z_][\w]*(?=\s*\()/ },
        { type: 'operator', pattern: /^(?::=|<-|==|!=|<=|>=|&&|\|\||\.\.\.|[=+\-*/%<>!&|^:])/ },
        { type: 'punctuation', pattern: /^[{}[\]().,;]/ },
      ];
    case 'clike':
      return [
        { type: 'comment', pattern: /^\/\/[^\n]*|^\/\*[\s\S]*?\*\// },
        { type: 'meta', pattern: /^#[a-zA-Z_]\w*|^@[A-Za-z_][\w.]*/ },
        { type: 'string', pattern: /^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'/ },
        { type: 'number', pattern: /^0[xX][\da-fA-F_]+|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?[fFdDlLuU]*/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${CLIKE_KEYWORDS})\\b`) },
        { type: 'number', pattern: new RegExp(`^(?:${CLIKE_CONSTANTS})\\b`) },
        { type: 'type', pattern: /^(?:int|long|short|char|byte|float|double|boolean|bool|size_t|string|String|[A-Z][A-Za-z0-9_]*)\b/ },
        { type: 'function', pattern: /^[a-zA-Z_][\w]*(?=\s*\()/ },
        { type: 'operator', pattern: /^(?:==|!=|<=|>=|&&|\|\||->|::|[=+\-*/%<>!&|^~?:])/ },
        { type: 'punctuation', pattern: /^[{}[\]().,;]/ },
      ];
    case 'css':
      return [
        { type: 'comment', pattern: /^\/\*[\s\S]*?\*\// },
        { type: 'comment', pattern: /^\/\/[^\n]*/ },
        { type: 'string', pattern: /^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'/ },
        { type: 'meta', pattern: /^@[a-zA-Z-]+/ },
        { type: 'variable', pattern: /^--[a-zA-Z0-9_-]+/ },
        { type: 'number', pattern: /^#[0-9a-fA-F]{3,8}\b|^-?\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|ms|deg|fr)?\b/ },
        { type: 'property', pattern: /^[a-z-]+(?=\s*:)/ },
        { type: 'function', pattern: /^[a-zA-Z-]+(?=\()/ },
        { type: 'tag', pattern: /^[.#]?[a-zA-Z_-][\w-]*/ },
        { type: 'punctuation', pattern: /^[{}[\]():;,>~+]/ },
      ];
    case 'shell':
      return [
        { type: 'comment', pattern: /^#[^\n]*/ },
        { type: 'string', pattern: /^"(?:\\.|[^"\\])*"|^'[^']*'/ },
        { type: 'variable', pattern: /^\$\{[^}]+\}|\$[A-Za-z_][\w]*|\$[0-9@*?#!-]/ },
        { type: 'meta', pattern: /^--?[a-zA-Z0-9][\w-]*/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${SHELL_KEYWORDS})\\b`) },
        { type: 'number', pattern: /^\b\d+(?:\.\d+)?\b/ },
        { type: 'operator', pattern: /^(?:&&|\|\||>>|<<|[|&;<>]=?|=)/ },
      ];
    case 'sql':
      return [
        { type: 'comment', pattern: /^--[^\n]*|^\/\*[\s\S]*?\*\// },
        { type: 'string', pattern: /^'(?:''|[^'])*'|^"(?:\\.|[^"\\\n])*"/ },
        { type: 'number', pattern: /^\d+(?:\.\d+)?\b/ },
        { type: 'keyword', pattern: new RegExp(`^(?:${SQL_KEYWORDS})\\b`, 'i') },
        { type: 'function', pattern: /^[a-zA-Z_][\w]*(?=\s*\()/ },
        { type: 'operator', pattern: /^(?:<>|!=|<=|>=|[=<>+\-*/])/ },
        { type: 'punctuation', pattern: /^[().,;]/ },
      ];
    case 'yaml':
    case 'toml':
      return [
        { type: 'comment', pattern: /^#[^\n]*/ },
        { type: 'meta', pattern: /^\[[^\]]+\]/ },
        { type: 'string', pattern: /^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'/ },
        { type: 'property', pattern: /^[A-Za-z0-9_.-]+(?=\s*[:=])/ },
        { type: 'keyword', pattern: /^(?:true|false|null|yes|no|on|off)\b/i },
        { type: 'number', pattern: /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/ },
        { type: 'punctuation', pattern: /^[:=,\-[\]{}]/ },
      ];
    default:
      return [];
  }
}

function pushToken(tokens: HighlightToken[], type: HighlightTokenType, value: string) {
  if (!value) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.type === type) {
    prev.value += value;
  } else {
    tokens.push({ type, value });
  }
}

function highlightMarkup(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;
  while (i < code.length) {
    const rest = code.slice(i);
    if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->');
      const len = end === -1 ? rest.length : end + 3;
      pushToken(tokens, 'comment', rest.slice(0, len));
      i += len;
      continue;
    }
    const doctype = /^<!DOCTYPE[^>]*>/i.exec(rest);
    if (doctype) {
      pushToken(tokens, 'meta', doctype[0]);
      i += doctype[0].length;
      continue;
    }
    const tagMatch = /^<\/?[A-Za-z][\w:-]*/.exec(rest);
    if (tagMatch) {
      const isClosing = tagMatch[0].startsWith('</');
      pushToken(tokens, 'punctuation', isClosing ? '</' : '<');
      pushToken(tokens, 'tag', tagMatch[0].slice(isClosing ? 2 : 1));
      i += tagMatch[0].length;
      while (i < code.length) {
        const inner = code.slice(i);
        const close = /^\/?>/.exec(inner);
        if (close) {
          pushToken(tokens, 'punctuation', close[0]);
          i += close[0].length;
          break;
        }
        const ws = /^\s+/.exec(inner);
        if (ws) {
          pushToken(tokens, 'plain', ws[0]);
          i += ws[0].length;
          continue;
        }
        const attr = /^[@:#]?[A-Za-z_][\w:.-]*/.exec(inner);
        if (attr) {
          pushToken(tokens, 'attr', attr[0]);
          i += attr[0].length;
          continue;
        }
        const eq = /^=/.exec(inner);
        if (eq) {
          pushToken(tokens, 'operator', '=');
          i += 1;
          continue;
        }
        const val = /^"(?:\\.|[^"\\])*"|^'(?:\\.|[^'\\])*'/.exec(inner);
        if (val) {
          pushToken(tokens, 'string', val[0]);
          i += val[0].length;
          continue;
        }
        pushToken(tokens, 'plain', inner[0]);
        i += 1;
      }
      continue;
    }
    const nextTag = rest.indexOf('<', 1);
    const chunk = nextTag === -1 ? rest : rest.slice(0, nextTag);
    pushToken(tokens, 'plain', chunk);
    i += chunk.length;
  }
  return tokens;
}

function highlightDiff(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const lines = code.split(/(\n)/);
  for (const part of lines) {
    if (part === '\n') {
      pushToken(tokens, 'plain', part);
    } else if (part.startsWith('@@') && part.includes('@@', 2)) {
      pushToken(tokens, 'meta', part);
    } else if (part.startsWith('+++') || part.startsWith('---') || part.startsWith('diff ') || part.startsWith('index ')) {
      pushToken(tokens, 'keyword', part);
    } else if (part.startsWith('+')) {
      pushToken(tokens, 'added', part);
    } else if (part.startsWith('-')) {
      pushToken(tokens, 'removed', part);
    } else {
      pushToken(tokens, 'plain', part);
    }
  }
  return tokens;
}

function highlightMarkdownSource(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const lines = code.split(/(\n)/);
  for (const part of lines) {
    if (part === '\n') {
      pushToken(tokens, 'plain', part);
    } else if (/^#{1,6}\s/.test(part)) {
      pushToken(tokens, 'keyword', part);
    } else if (/^\s*>/.test(part)) {
      pushToken(tokens, 'comment', part);
    } else if (/^\s*(?:```|~~~)/.test(part)) {
      pushToken(tokens, 'meta', part);
    } else if (/^\s*(?:[-*+]|\d+\.)\s/.test(part)) {
      const m = /^(\s*(?:[-*+]|\d+\.)\s)(.*)$/.exec(part)!;
      pushToken(tokens, 'operator', m[1]);
      pushToken(tokens, 'plain', m[2]);
    } else {
      pushToken(tokens, 'plain', part);
    }
  }
  return tokens;
}

export function highlightCode(code: string, rawLanguage?: string): HighlightToken[] {
  if (!code) return [];
  if (code.length > MAX_HIGHLIGHT_CHARS) return [{ type: 'plain', value: code }];
  const { id } = normalizeLanguage(rawLanguage);
  if (id === 'plain') return [{ type: 'plain', value: code }];
  if (id === 'markup') return highlightMarkup(code);
  if (id === 'diff') return highlightDiff(code);
  if (id === 'markdown') return highlightMarkdownSource(code);

  const rules = buildRuleSet(id);
  if (!rules.length) return [{ type: 'plain', value: code }];

  const tokens: HighlightToken[] = [];
  let i = 0;
  while (i < code.length) {
    const rest = code.slice(i);
    // Preserve whitespace runs quickly.
    const ws = /^\s+/.exec(rest);
    if (ws) {
      pushToken(tokens, 'plain', ws[0]);
      i += ws[0].length;
      continue;
    }

    let matched = false;
    for (const rule of rules) {
      // Handle property rule that checks preceding dot safely without lookbehind issues.
      if (rule.pattern.source.startsWith('^(?<=\\.)')) {
        if (i > 0 && code[i - 1] === '.') {
          const prop = /^[a-zA-Z_$][\w$]*/.exec(rest);
          if (prop) {
            pushToken(tokens, rule.type, prop[0]);
            i += prop[0].length;
            matched = true;
            break;
          }
        }
        continue;
      }
      const m = rule.pattern.exec(rest);
      if (m && m[0].length > 0) {
        pushToken(tokens, rule.type, m[0]);
        i += m[0].length;
        matched = true;
        break;
      }
    }

    if (!matched) {
      // Consume an identifier word or single character to avoid O(n) slicing per char on identifiers.
      const word = /^[a-zA-Z_$][\w$]*/.exec(rest);
      if (word) {
        pushToken(tokens, 'plain', word[0]);
        i += word[0].length;
      } else {
        pushToken(tokens, 'plain', rest[0]);
        i += 1;
      }
    }
  }

  return tokens;
}
