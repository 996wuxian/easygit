import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDocumentScope } from './DocumentScope';
import './context-menu.css';

export function ContextMenu({ x, y, label, onClose, children, compact = false, container }: {
  x: number; y: number; label: string; onClose: () => void; children: ReactNode; compact?: boolean;
  container?: HTMLElement | null;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const document = useDocumentScope();
  const window = document.defaultView!;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const previous = document.activeElement as HTMLElement | null;
    setPosition({ left: Math.max(8, Math.min(x, window.innerWidth - root.offsetWidth - 8)), top: Math.max(8, Math.min(y, window.innerHeight - root.offsetHeight - 8)) });
    root.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const close = () => closeRef.current();
    const outside = (event: Event) => { if (!event.composedPath().includes(root)) close(); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    if (compact) {
      document.addEventListener('focusin', outside, true);
      document.addEventListener('wheel', close, { capture: true, passive: true });
    }
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      if (compact) {
        document.removeEventListener('focusin', outside, true);
        document.removeEventListener('wheel', close, true);
      }
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      if (previous?.isConnected && root.contains(document.activeElement)) previous.focus({ preventScroll: true });
    };
  }, [window, document, x, y, compact]);
  return createPortal(<div className={`context-menu${compact ? ' context-menu--compact' : ''}`} role="menu" aria-label={label} ref={rootRef} style={position}
    onContextMenu={event => event.preventDefault()} onKeyDown={event => {
      event.stopPropagation();
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); onClose(); }
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && buttons.length) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    }}>{children}</div>, container ?? document.body);
}
