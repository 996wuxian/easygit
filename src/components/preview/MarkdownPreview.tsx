import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type UIEventHandler,
} from 'react';
import Markdown, { type Components } from 'react-markdown';
import gfm from 'remark-gfm';
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconBulb,
  IconCheck,
  IconChevronsDown,
  IconCopy,
  IconExternalLink,
  IconFlame,
  IconInfoCircle,
  IconPhoto,
  IconTag,
} from '@tabler/icons-react';
import { highlightCode, normalizeLanguage } from './codeHighlight';
import {
  buildUnifiedDisplayEntries,
  MAX_MARKDOWN_BYTES,
  parseFrontmatter,
  type MarkdownDiffSide,
  type MarkdownDiffStatus,
  type MarkdownUnifiedDiff,
  type MarkdownUnifiedDisplayEntry,
  type ParsedFrontmatter,
} from './markdownDiff';
import './markdown.css';

export interface MarkdownPreviewProps {
  text?: string;
  blob?: Blob;
  variant?: 'document' | 'diff' | 'split' | 'unified';
  diffSide?: MarkdownDiffSide;
  unifiedDiff?: MarkdownUnifiedDiff;
  collapseContext?: boolean;
  scrollRef?: RefObject<HTMLElement | null>;
  onScroll?: UIEventHandler<HTMLElement>;
}

type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

const ALERT_META: Record<AlertKind, { label: string; icon: typeof IconInfoCircle }> = {
  note: { label: '说明', icon: IconInfoCircle },
  tip: { label: '提示', icon: IconBulb },
  important: { label: '重要', icon: IconAlertCircle },
  warning: { label: '警告', icon: IconAlertTriangle },
  caution: { label: '注意', icon: IconFlame },
};

const DIFF_STATUS_LABEL: Record<Exclude<MarkdownDiffStatus, 'unchanged'>, string> = {
  added: '新增',
  removed: '删除',
  changed: '修改',
};

function extractPlainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractPlainText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return extractPlainText(node.props.children);
  return '';
}

function summarizeImageSrc(src?: string): string {
  if (!src) return '';
  if (/^data:/i.test(src)) return '内嵌图片';
  const cleaned = src.split(/[?#]/)[0] ?? '';
  if (cleaned.length <= 42) return cleaned;
  const parts = cleaned.split('/').filter(Boolean);
  return parts.length >= 2 ? `…/${parts.slice(-2).join('/')}` : cleaned.slice(-40);
}

function CodeBlock({ code, rawLanguage }: { code: string; rawLanguage?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const trimmed = code.endsWith('\n') ? code.slice(0, -1) : code;
  const lang = useMemo(() => normalizeLanguage(rawLanguage), [rawLanguage]);
  const tokens = useMemo(() => highlightCode(trimmed, rawLanguage), [trimmed, rawLanguage]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }

  return <div className="md-code-block" data-lang={lang.id}>
    <div className="md-code-header">
      <span className="md-code-lang">{lang.label || '代码'}</span>
      <button
        type="button"
        className={`md-code-copy${copied ? ' is-copied' : ''}`}
        aria-label={copied ? '已复制代码' : '复制代码'}
        onClick={() => { void handleCopy(); }}
      >
        {copied ? <IconCheck size={13} aria-hidden="true" /> : <IconCopy size={13} aria-hidden="true" />}
        <span>{copied ? '已复制' : '复制'}</span>
      </button>
    </div>
    <pre className="md-code-pre">
      <code className="md-code-body">
        {tokens.map((token, index) => token.type === 'plain'
          ? token.value
          : <span key={index} className={`md-tok-${token.type}`}>{token.value}</span>)}
      </code>
    </pre>
  </div>;
}

function parseAlertChildren(children: ReactNode): { kind: AlertKind; content: ReactNode[] } | null {
  const nodes = Children.toArray(children);
  const firstIdx = nodes.findIndex(node => !(typeof node === 'string' && node.trim() === ''));
  if (firstIdx === -1) return null;

  const first = nodes[firstIdx];
  if (!isValidElement<{ children?: ReactNode }>(first) || first.type !== 'p') return null;

  const paragraphParts = Children.toArray(first.props.children);
  if (!paragraphParts.length || typeof paragraphParts[0] !== 'string') return null;

  const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n|[ \t]+|$)/i.exec(paragraphParts[0]);
  if (!match) return null;

  const kind = match[1].toLowerCase() as AlertKind;
  const remainder = paragraphParts[0].slice(match[0].length);
  const nextParts = [...paragraphParts];
  if (remainder) {
    nextParts[0] = remainder;
  } else {
    nextParts.shift();
    if (isValidElement(nextParts[0]) && nextParts[0].type === 'br') nextParts.shift();
  }

  const nextNodes = [...nodes];
  if (nextParts.length > 0) {
    nextNodes[firstIdx] = cloneElement(first as ReactElement<{ children?: ReactNode }>, {}, nextParts);
  } else {
    nextNodes.splice(firstIdx, 1);
  }

  return { kind, content: nextNodes };
}

function FrontmatterCard({
  frontmatter,
  status,
  badgeLabel,
}: {
  frontmatter: ParsedFrontmatter;
  status?: MarkdownDiffStatus;
  badgeLabel?: string;
}) {
  const diffClass = status && status !== 'unchanged' ? ` md-diff-block md-diff-block--${status}` : '';
  return <section
    className={`md-frontmatter${diffClass}`}
    aria-label="文档属性"
    data-diff-status={status && status !== 'unchanged' ? status : undefined}
    data-diff-change={status && status !== 'unchanged' ? 'true' : undefined}
  >
    <div className="md-frontmatter-header">
      <IconTag size={12} aria-hidden="true" />
      <span>文档属性</span>
      {status && status !== 'unchanged' && (
        <span className={`md-diff-badge md-diff-badge--${status}`}>{badgeLabel ?? DIFF_STATUS_LABEL[status]}</span>
      )}
    </div>
    <dl className="md-frontmatter-grid">
      {frontmatter.entries.map((entry, index) => (
        <div key={`${entry.key}-${index}`} className="md-frontmatter-item">
          <dt>{entry.key}</dt>
          <dd title={entry.value || '—'}>{entry.value || '—'}</dd>
        </div>
      ))}
    </dl>
  </section>;
}

const markdownComponents: Components = {
  a: ({ children, href }) => {
    const external = Boolean(href && /^https?:\/\//i.test(href));
    return <span className="preview-link md-link" title={href} data-href={href}>
      <span>{children}</span>
      {external && <IconExternalLink size={12} className="md-link-icon" aria-hidden="true" />}
    </span>;
  },
  img: ({ alt, src }) => {
    const shortSrc = summarizeImageSrc(src);
    return <span className="md-image-placeholder" title={src || alt || '图片'}>
      <IconPhoto size={14} aria-hidden="true" />
      <span className="md-image-alt">{alt || '未命名图片'}</span>
      {shortSrc && <small className="md-image-src">{shortSrc}</small>}
    </span>;
  },
  pre: ({ children }) => {
    const child = Children.toArray(children).find(node => isValidElement(node));
    if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
      const code = extractPlainText(child.props.children);
      return <CodeBlock code={code} rawLanguage={child.props.className} />;
    }
    return <pre className="md-code-pre">{children}</pre>;
  },
  code: ({ className, children, ...rest }) => {
    return <code className={className ? `md-inline-code ${className}` : 'md-inline-code'} {...rest}>{children}</code>;
  },
  table: ({ children }) => (
    <div className="md-table-wrap">
      <table>{children}</table>
    </div>
  ),
  blockquote: ({ children }) => {
    const alert = parseAlertChildren(children);
    if (alert) {
      const meta = ALERT_META[alert.kind];
      const Icon = meta.icon;
      return <div className={`md-alert md-alert--${alert.kind}`} role="note">
        <div className="md-alert-title">
          <Icon size={15} aria-hidden="true" />
          <span>{meta.label}</span>
        </div>
        {alert.content.length > 0 && <div className="md-alert-body">{alert.content}</div>}
      </div>;
    }
    return <blockquote>{children}</blockquote>;
  },
  input: ({ type, checked, ...rest }) => {
    if (type === 'checkbox') {
      return <input
        type="checkbox"
        className="md-task-checkbox"
        checked={Boolean(checked)}
        disabled
        readOnly
        aria-label={checked ? '已完成任务' : '未完成任务'}
      />;
    }
    return <input type={type} {...rest} />;
  },
};

function renderMarkdownSegment(source: string, referenceDefs?: string) {
  const full = referenceDefs ? `${source}\n\n${referenceDefs}` : source;
  return <Markdown skipHtml remarkPlugins={[gfm]} components={markdownComponents}>{full}</Markdown>;
}

interface GroupedDiffSegment {
  id: string;
  status: MarkdownDiffStatus;
  markdown: string;
}

function groupDiffBlocks(diffSide: MarkdownDiffSide): GroupedDiffSegment[] {
  const segments: GroupedDiffSegment[] = [];
  for (const block of diffSide.blocks) {
    const last = segments[segments.length - 1];
    if (block.status === 'unchanged' && last && last.status === 'unchanged') {
      last.markdown = `${last.markdown}\n\n${block.markdown}`;
    } else {
      segments.push({ id: block.id, status: block.status, markdown: block.markdown });
    }
  }
  return segments;
}

type GroupedUnifiedNode =
  | { kind: 'unchanged'; id: string; markdown: string }
  | { kind: 'collapsed'; id: string; count: number }
  | { kind: 'added'; id: string; markdown: string }
  | { kind: 'removed'; id: string; markdown: string }
  | { kind: 'changed'; id: string; originalMarkdown: string; modifiedMarkdown: string };

function groupUnifiedEntries(entries: MarkdownUnifiedDisplayEntry[]): GroupedUnifiedNode[] {
  const nodes: GroupedUnifiedNode[] = [];
  for (const entry of entries) {
    if (entry.kind === 'collapsed') {
      nodes.push({ kind: 'collapsed', id: entry.id, count: entry.items.length });
      continue;
    }
    const { item } = entry;
    if (item.status === 'unchanged') {
      const last = nodes[nodes.length - 1];
      if (last && last.kind === 'unchanged') {
        last.markdown = `${last.markdown}\n\n${item.markdown}`;
      } else {
        nodes.push({ kind: 'unchanged', id: item.id, markdown: item.markdown });
      }
    } else if (item.status === 'added') {
      nodes.push({ kind: 'added', id: item.id, markdown: item.markdown });
    } else if (item.status === 'removed') {
      nodes.push({ kind: 'removed', id: item.id, markdown: item.markdown });
    } else {
      nodes.push({
        kind: 'changed',
        id: item.id,
        originalMarkdown: item.originalMarkdown,
        modifiedMarkdown: item.modifiedMarkdown,
      });
    }
  }
  return nodes;
}

export default function MarkdownPreview({
  text,
  blob,
  variant = 'document',
  diffSide,
  unifiedDiff,
  collapseContext = true,
  scrollRef,
  onScroll,
}: MarkdownPreviewProps) {
  const [content, setContent] = useState('');
  const [readError, setReadError] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setExpandedGroups(new Set());
  }, [unifiedDiff, collapseContext]);

  useEffect(() => {
    if (diffSide || unifiedDiff || text !== undefined) return;
    if (!blob || blob.size > MAX_MARKDOWN_BYTES) return;
    let active = true;
    setReadError(false);
    void blob.text().then(
      value => { if (active) setContent(value); },
      () => { if (active) { setReadError(true); setContent('读取 Markdown 失败'); } },
    );
    return () => { active = false; };
  }, [blob, text, diffSide, unifiedDiff]);

  const rawText = text ?? content;
  const parsed = useMemo(() => (diffSide || unifiedDiff ? null : parseFrontmatter(rawText)), [diffSide, unifiedDiff, rawText]);
  const groupedSegments = useMemo(() => (diffSide ? groupDiffBlocks(diffSide) : null), [diffSide]);
  const unifiedNodes = useMemo(() => {
    if (!unifiedDiff) return null;
    const { entries } = buildUnifiedDisplayEntries(unifiedDiff.items, collapseContext, expandedGroups);
    return groupUnifiedEntries(entries);
  }, [unifiedDiff, collapseContext, expandedGroups]);

  if (!diffSide && !unifiedDiff && blob && blob.size > MAX_MARKDOWN_BYTES) {
    return <p role="alert" className="md-status-message">Markdown 超过 2 MiB，请使用源码视图。</p>;
  }

  const isEmpty = unifiedDiff
    ? !unifiedDiff.frontmatter && unifiedDiff.items.length === 0
    : diffSide
      ? !diffSide.frontmatter && diffSide.blocks.length === 0
      : !readError && rawText.trim().length === 0;

  return <article
    ref={scrollRef}
    onScroll={onScroll}
    className={`preview-paper markdown-preview markdown-preview--${variant}`}
  >
    <div className="md-prose">
      {isEmpty ? (
        <p className="md-empty-hint">此 Markdown 文件暂无内容。</p>
      ) : unifiedDiff && unifiedNodes ? (
        <>
          {unifiedDiff.frontmatter && (
            unifiedDiff.frontmatter.status === 'changed' ? (
              <div className="md-diff-pair" data-diff-status="changed" data-diff-change="true">
                <FrontmatterCard frontmatter={unifiedDiff.frontmatter.original} status="removed" badgeLabel="修改前" />
                <FrontmatterCard frontmatter={unifiedDiff.frontmatter.modified} status="added" badgeLabel="修改后" />
              </div>
            ) : unifiedDiff.frontmatter.status === 'removed' ? (
              <FrontmatterCard frontmatter={unifiedDiff.frontmatter.original} status="removed" />
            ) : (
              <FrontmatterCard frontmatter={unifiedDiff.frontmatter.modified} status={unifiedDiff.frontmatter.status} />
            )
          )}
          {unifiedNodes.map(node => {
            if (node.kind === 'collapsed') {
              return <button
                key={node.id}
                type="button"
                className="md-diff-fold"
                onClick={() => setExpandedGroups(prev => new Set(prev).add(node.id))}
              >
                <IconChevronsDown size={14} aria-hidden="true" />
                <span>展开 {node.count} 段未改动内容</span>
              </button>;
            }
            if (node.kind === 'unchanged') {
              return <div key={node.id} className="md-diff-segment">
                {renderMarkdownSegment(node.markdown, unifiedDiff.modifiedRefDefs)}
              </div>;
            }
            if (node.kind === 'changed') {
              return <div key={node.id} className="md-diff-pair" data-diff-status="changed" data-diff-change="true">
                <div className="md-diff-block md-diff-block--removed md-diff-pair-part">
                  <span className="md-diff-badge md-diff-badge--removed">修改前</span>
                  {renderMarkdownSegment(node.originalMarkdown, unifiedDiff.originalRefDefs)}
                </div>
                <div className="md-diff-block md-diff-block--added md-diff-pair-part">
                  <span className="md-diff-badge md-diff-badge--added">修改后</span>
                  {renderMarkdownSegment(node.modifiedMarkdown, unifiedDiff.modifiedRefDefs)}
                </div>
              </div>;
            }
            const refDefs = node.kind === 'removed' ? unifiedDiff.originalRefDefs : unifiedDiff.modifiedRefDefs;
            return <div
              key={node.id}
              className={`md-diff-block md-diff-block--${node.kind}`}
              data-diff-status={node.kind}
              data-diff-change="true"
            >
              <span className={`md-diff-badge md-diff-badge--${node.kind}`}>
                {DIFF_STATUS_LABEL[node.kind]}
              </span>
              {renderMarkdownSegment(node.markdown, refDefs)}
            </div>;
          })}
        </>
      ) : diffSide && groupedSegments ? (
        <>
          {diffSide.frontmatter && (
            <FrontmatterCard frontmatter={diffSide.frontmatter} status={diffSide.frontmatter.status} />
          )}
          {groupedSegments.map(segment => {
            if (segment.status === 'unchanged') {
              return <div key={segment.id} className="md-diff-segment">
                {renderMarkdownSegment(segment.markdown, diffSide.referenceDefs)}
              </div>;
            }
            return <div
              key={segment.id}
              className={`md-diff-block md-diff-block--${segment.status}`}
              data-diff-status={segment.status}
              data-diff-change="true"
            >
              <span className={`md-diff-badge md-diff-badge--${segment.status}`}>
                {DIFF_STATUS_LABEL[segment.status]}
              </span>
              {renderMarkdownSegment(segment.markdown, diffSide.referenceDefs)}
            </div>;
          })}
        </>
      ) : (
        <>
          {parsed?.frontmatter && <FrontmatterCard frontmatter={parsed.frontmatter} />}
          {parsed && parsed.body.trim().length > 0 && renderMarkdownSegment(parsed.body)}
        </>
      )}
    </div>
  </article>;
}
