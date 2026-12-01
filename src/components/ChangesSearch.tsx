import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { IconSearch, IconX } from '@tabler/icons-react';
import './branches/branches.css';

export function ChangesSearch({ query, onQueryChange, openSignal = 0 }: {
  query: string;
  onQueryChange: (query: string) => void;
  openSignal?: number;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const lastSignal = useRef(openSignal);
  const popupId = useId();
  const close = () => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); };

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(360, window.innerWidth - 16);
    const height = popupRef.current?.getBoundingClientRect().height || 64;
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const upwards = below < height && above > below;
    const desiredTop = upwards ? rect.top - height - 6 : rect.bottom + 6;
    setPosition({
      width,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(desiredTop, window.innerHeight - height - 8)),
    });
  }, []);

  useEffect(() => {
    if (openSignal === lastSignal.current) return;
    lastSignal.current = openSignal;
    setOpen(true);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [openSignal]);

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !triggerRef.current?.contains(event.target) && !popupRef.current?.contains(event.target)) setOpen(false);
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && triggerRef.current && event.target.contains(triggerRef.current)) updatePosition();
    };
    const resize = () => setOpen(false);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [open, updatePosition]);

  return <>
    <button
      ref={triggerRef}
      type="button"
      className={`icon-button panel-search-changes-button${query.trim() ? ' filtering' : ''}`}
      aria-label="搜索变更文件"
      title={query.trim() ? `正在筛选变更文件：${query}` : '筛选变更文件 · /'}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? popupId : undefined}
      onClick={() => setOpen(value => !value)}
    >
      <IconSearch size={16} />
    </button>
    {open && createPortal(<div
      ref={popupRef}
      id={popupId}
      role="dialog"
      aria-label="搜索变更文件"
      className="branch-search-popover"
      style={position}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== triggerRef.current) setOpen(false); }}
    >
      <div className="branch-search-heading">
        <div className="branch-search-input">
          <IconSearch size={16} aria-hidden="true" />
          <div className="branch-search-field">
            <input
              ref={inputRef}
              autoFocus
              type="search"
              aria-label="筛选变更文件"
              placeholder="筛选变更文件…"
              value={query}
              onChange={event => onQueryChange(event.target.value)}
            />
            {query && <button type="button" className="branch-search-clear" aria-label="清除文件筛选" title="清除筛选" onClick={() => { onQueryChange(''); inputRef.current?.focus(); }}><IconX size={14} stroke={1.5} aria-hidden="true" /></button>}
          </div>
        </div>
        <button type="button" className="icon-button" aria-label="关闭文件搜索" onClick={close}><IconX size={16} /></button>
      </div>
    </div>, document.body)}
  </>;
}
