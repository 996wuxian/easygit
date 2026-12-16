import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { IconCheck, IconChevronDown, IconPinFilled, IconSearch } from '@tabler/icons-react';
import type { RecentRepository } from '../services/useRepository';
import { isWorkspacePinned, workspaceGroupOf, type WorkspaceOrganization } from '../services/workspaceOrganization';
import './repository-switcher.css';

interface RepositorySwitcherProps {
  workspaces: RecentRepository[];
  organization: WorkspaceOrganization;
  selectedPath: string;
  busy: boolean;
  onOpen: (path: string) => void | Promise<void>;
  onContextMenu: (workspace: RecentRepository, event: MouseEvent<HTMLElement>, container: HTMLElement | null) => void;
}

export function RepositorySwitcher({ busy, onOpen, ...props }: RepositorySwitcherProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    if (busy) { setOpen(false); return; }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [open, busy]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return <div className="repository-switcher" ref={root} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button type="button" className="repository-switch-trigger" ref={trigger} disabled={busy}
      aria-label="切换项目" title="搜索并切换全部项目" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>
      <span>切换项目</span><IconChevronDown size={15} aria-hidden="true" />
    </button>
    {open && !busy && <ProjectPicker {...props} id={id} onClose={close} onChoose={path => { close(); void onOpen(path); }} />}
  </div>;
}

function ProjectPicker({ workspaces, organization, selectedPath, id, onClose, onChoose, onContextMenu }: Omit<RepositorySwitcherProps, 'busy' | 'onOpen'> & {
  id: string; onClose: () => void; onChoose: (path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(() => Math.max(0, workspaces.findIndex(item => item.path === selectedPath)));
  const activeCell = useRef<HTMLDivElement>(null);
  // 菜单挂在面板内，聚焦菜单项或点击操作时不会触发面板的外部关闭逻辑。
  const picker = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase().replaceAll('\\', '/');
  const matches = workspaces.filter(item => !search || item.name.toLowerCase().includes(search)
    || item.path.toLowerCase().replaceAll('\\', '/').includes(search)
    || (workspaceGroupOf(organization, item.path)?.name ?? '未分组').toLowerCase().includes(search));
  const active = Math.min(cursor, matches.length - 1);
  const columns = window.innerWidth >= 900 ? 3 : window.innerWidth >= 640 ? 2 : 1;
  const gridId = `${id}-grid`;

  useLayoutEffect(() => {
    activeCell.current?.scrollIntoView({ block: 'nearest' });
  }, [active, query]);

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const input = event.currentTarget;
    if (event.key === 'Escape') onClose();
    else if (event.key === 'Enter') {
      if (matches[active]) onChoose(matches[active].path);
    } else if (matches.length && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      let next = active;
      if (event.key === 'ArrowDown') next += columns;
      else if (event.key === 'ArrowUp') next -= columns;
      else if (event.key === 'ArrowRight' && input.selectionStart === query.length) next++;
      else if (event.key === 'ArrowLeft' && input.selectionEnd === 0) next--;
      else return;
      setCursor(Math.max(0, Math.min(next, matches.length - 1)));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return <div className="project-picker" role="dialog" aria-label="切换项目" id={id} ref={picker}>
    <div className="project-picker-search">
      <IconSearch size={17} aria-hidden="true" />
      <input autoFocus type="search" role="combobox" aria-label="搜索全部项目" placeholder="搜索项目名称、路径或分组"
        aria-expanded="true" aria-haspopup="grid" aria-controls={gridId} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${gridId}-${active}` : undefined}
        value={query} onChange={event => { setQuery(event.target.value); setCursor(0); }} onKeyDown={handleKey} />
      <span role="status">{search ? `${matches.length} / ${workspaces.length}` : `全部项目 · ${workspaces.length}`}</span>
    </div>
    <div role="grid" aria-label="全部项目" id={gridId} className="project-picker-grid">
      {Array.from({ length: Math.ceil(matches.length / columns) }, (_, row) =>
        <div key={row} role="row" className="project-picker-row" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {matches.slice(row * columns, (row + 1) * columns).map((item, column) => {
            const index = row * columns + column;
            const group = workspaceGroupOf(organization, item.path);
            const current = item.path === selectedPath;
            return <div key={item.path} role="gridcell" id={`${gridId}-${index}`} aria-selected={index === active}
              aria-current={current ? 'page' : undefined} title={item.path} ref={index === active ? activeCell : undefined}
              className="project-picker-item" onMouseDown={event => event.preventDefault()} onClick={() => onChoose(item.path)}
              onContextMenu={event => onContextMenu(item, event, picker.current)}>
              <span className="repository-item-initial" aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}
                {group && <span className="workspace-group-dot repository-entry-group-dot" data-color={group.color} />}
              </span>
              <div className="project-picker-info">
                <strong>{item.name}</strong>
                <small>{group && `${group.name} · `}{item.path}</small>
              </div>
              {isWorkspacePinned(organization, item.path) && <IconPinFilled size={13} aria-label="已置顶" />}
              {current && <IconCheck size={16} aria-label="当前项目" />}
            </div>;
          })}
        </div>)}
    </div>
    {!matches.length && <div className="project-picker-empty">没有匹配的项目</div>}
  </div>;
}
