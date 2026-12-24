import { useEffect, useState } from 'react';
import { unzipRaw } from 'unzipit';
import { imageSizeLabel } from '../files/imagePreview';

type Section = { title: string; lines?: string[]; rows?: string[][] };
const tags = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const text = (el: Element) => tags(el, 't').map(t => t.textContent).join('');

export async function readOffice(blob: Blob, ext: string): Promise<Section[]> {
  const { entries } = await unzipRaw(blob);
  if (entries.length > 10000) throw Error('文件条目过多。');
  if (ext === 'zip') return [{ title: entries.length + ' 个条目', lines: entries.map(e => e.name + ' · ' + imageSizeLabel(e.size)) }];
  let remaining = 8 * 1024 * 1024;
  async function xml(name: string) {
    const entry = entries.find(e => e.name === name);
    if (!entry || entry.encrypted || entry.size > remaining) throw Error('文档已加密、结构不完整或超出预览限制。');
    const stream = await entry.stream();
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let value = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      remaining -= chunk.value.length;
      if (remaining < 0) { await reader.cancel(); throw Error('文档超出预览限制。'); }
      value += decoder.decode(chunk.value, { stream: true });
    }
    value += decoder.decode();
    if (/<!DOCTYPE|<!ENTITY/i.test(value)) throw Error('文档包含不支持的 XML 声明。');
    const doc = new DOMParser().parseFromString(value, 'application/xml');
    if (doc.querySelector('parsererror')) throw Error('解析文档失败。');
    return doc;
  }
  if (ext === 'docx') return [{ title: '正文', lines: tags(await xml('word/document.xml'), 'p').slice(0, 3000).map(text) }];
  const slides = ext === 'pptx';
  const pattern = slides ? /^ppt\/slides\/slide\d+\.xml$/ : /^xl\/worksheets\/sheet\d+\.xml$/;
  const paths = entries.map(e => e.name).filter(name => pattern.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!paths.length) throw Error('未找到可预览内容。');
  const strings = !slides && entries.some(e => e.name === 'xl/sharedStrings.xml')
    ? tags(await xml('xl/sharedStrings.xml'), 'si').map(text) : [];
  const sections: Section[] = [];
  for (const name of paths.slice(0, 100)) {
    const doc = await xml(name);
    if (slides) sections.push({ title: '幻灯片 ' + (sections.length + 1), lines: tags(doc, 'p').map(text) });
    else {
      const rows = tags(doc, 'row').slice(0, 200).map(row => {
        const cells: string[] = [];
        for (const cell of tags(row, 'c').slice(0, 50)) {
          const column = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0] ?? '';
          const index = column ? [...column].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length;
          if (index >= 50) continue;
          while (cells.length < index) cells.push('');
          const v = tags(cell, 'v')[0]?.textContent ?? text(cell);
          cells[index] = cell.getAttribute('t') === 's' ? strings[Number(v)] ?? '' : v;
        }
        return cells;
      });
      sections.push({ title: '工作表 ' + (sections.length + 1) + ' · 最多 200 行 × 50 列', rows });
    }
  }
  return sections;
}

export default function DocumentPreview({ blob, file }: { blob: Blob; file: string }) {
  const [data, setData] = useState<Section[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const ext = file.split('.').pop()!.toLowerCase();
    if (['rar', '7z', 'tar', 'gz'].includes(ext)) {
      const worker = new Worker(new URL('./archive.worker.ts', import.meta.url), { type: 'module' });
      const stop = () => { worker.terminate(); clearTimeout(timeout); };
      const timeout = setTimeout(() => { stop(); setError('读取压缩包超时。'); }, 15000);
      worker.onmessage = ({ data }) => { stop(); if (data.error) setError(data.error); else setData([data]); };
      worker.onerror = () => { stop(); setError('无法读取压缩包。'); };
      worker.postMessage(new File([blob], file));
      return stop;
    }
    void readOffice(blob, ext).then(result => { if (active) setData(result); })
      .catch(() => { if (active) setError('文件已加密、损坏或超出预览限制。'); });
    return () => { active = false; };
  }, [blob, file]);
  const section = data[index];
  if (!section) return <p role={error ? 'alert' : 'status'}>{error || '正在读取文档…'}</p>;
  return <>
    <div className="preview-bar">{data.length > 1 ? <select aria-label="选择页面" value={index} onChange={e => setIndex(Number(e.target.value))}>
      {data.map((s, i) => <option key={i} value={i}>{s.title}</option>)}</select> : section.title}</div>
    <div className="preview-paper">
      {section.lines?.map((line, i) => <div key={i}>{line}</div>)}
      {section.rows && <table><tbody>{section.rows.map((row, i) => <tr key={i}>{row.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table>}
    </div>
  </>;
}
