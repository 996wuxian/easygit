import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';

export default function MarkdownPreview({ text, blob }: { text?: string; blob?: Blob }) {
  const [content, setContent] = useState('');
  useEffect(() => {
    if (!blob || blob.size > 2 * 1024 * 1024) return;
    let active = true;
    void blob.text().then(value => { if (active) setContent(value); }, () => { if (active) setContent('读取 Markdown 失败'); });
    return () => { active = false; };
  }, [blob]);
  if (blob && blob.size > 2 * 1024 * 1024) return <p role="alert">Markdown 超过 2 MiB，请使用源码视图。</p>;
  return <article className="preview-paper markdown-preview">
    <Markdown skipHtml remarkPlugins={[gfm]} components={{
      a: ({ children, href }) => <span className="preview-link" title={href}>{children}</span>,
      img: ({ alt }) => <span>［图片 · {alt || '未命名'}］</span>,
    }}>{text ?? content}</Markdown>
  </article>;
}
