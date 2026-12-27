import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { IconCheck, IconChevronDown, IconPinFilled, IconSearch } from '@tabler/icons-react';
import type { RecentRepository } from '../services/useRepository';
import { isWorkspacePinned, type WorkspaceOrganization } from '../services/workspaceOrganization';
import './repository-switcher.css';

interface RepositorySwitcherProps {
  workspaces: RecentRepository[];
  organization: WorkspaceOrganization;
  selectedPath: string;
  changeCounts: ReadonlyMap<string, number>;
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

function ProjectPicker({ workspaces, organization, selectedPath, changeCounts, id, onClose, onChoose, onContextMenu }: Omit<RepositorySwitcherProps, 'busy' | 'onOpen'> & {
  id: string; onClose: () => void; onChoose: (path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [cursorPath, setCursorPath] = useState(selectedPath);
  const activeCell = useRef<HTMLDivElement>(null);
  // 菜单挂在面板内，聚焦菜单项或点击操作时不会触发面板的外部关闭逻辑。
  const picker = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase().replaceAll('\\', '/');
  const columns = window.innerWidth >= 900 ? 3 : window.innerWidth >= 640 ? 2 : 1;
  const sections = [...organization.groups, null].map(group => ({
    group, name: group?.name ?? '未分组', items: [] as RecentRepository[],
  }));
  const byGroup = new Map(sections.map(section => [section.group?.id, section]));
  for (const item of workspaces) {
    const section = byGroup.get(organization.groupByPath[item.path]) ?? sections[sections.length - 1];
    if (!search || item.name.toLowerCase().includes(search)
      || item.path.toLowerCase().replaceAll('\\', '/').includes(search)
      || section.name.toLowerCase().includes(search)) section.items.push(item);
  }

  const matches = sections.flatMap(section => section.items);
  const active = matches.length ? Math.max(0, matches.findIndex(item => item.path === cursorPath)) : -1;
  // 每组独立换行，方向键按实际行宽移动。
  let offset = 0;
  const groups = sections.filter(section => section.items.length).map(section => {
    const rows = [];
    for (let i = 0; i < section.items.length; i += columns) {
      const items = section.items.slice(i, i + columns);
      rows.push({ start: offset, items });
      offset += items.length;
    }
    return { ...section, rows };
  });
  const gridId = `${id}-grid`;

  useLayoutEffect(() => {
    activeCell.current?.scrollIntoView({ block: 'nearest' });
  }, [cursorPath, query]);

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const input = event.currentTarget;
    if (event.key === 'Escape') onClose();
    else if (event.key === 'Enter') {
      if (matches[active]) onChoose(matches[active].path);
    } else if (matches.length && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      let next = active;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const rows = groups.flatMap(group => group.rows);
        const row = rows.findIndex(entry => active < entry.start + entry.items.length);
        const target = rows[row + (event.key === 'ArrowDown' ? 1 : -1)];
        if (target) next = target.start + Math.min(active - rows[row].start, target.items.length - 1);
      } else if (event.key === 'ArrowRight' && input.selectionStart === query.length) next++;
      else if (event.key === 'ArrowLeft' && input.selectionEnd === 0) next--;
      else return;
      setCursorPath(matches[next]?.path ?? matches[active].path);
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
        value={query} onChange={event => { setQuery(event.target.value); setCursorPath(''); }} onKeyDown={handleKey} />
      <span role="status">{search ? `${matches.length} / ${workspaces.length}` : `全部项目 · ${workspaces.length}`}</span>
    </div>
    <div role="grid" aria-label="全部项目" id={gridId} className="project-picker-grid">
      {groups.map(({ group, name, rows }) =>
        <div key={group?.id ?? ''} role="rowgroup" aria-label={name} className="project-picker-group">
          <div className="project-picker-heading" aria-hidden="true">
            <span className="workspace-group-dot" data-color={group?.color ?? 'slate'} />{name}
          </div>
          {rows.map(({ start, items }) =>
            <div key={start} role="row" className="project-picker-row" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
              {items.map((item, column) => {
                const index = start + column;
                const current = item.path === selectedPath;
                const count = changeCounts.get(item.path);
                return <div key={item.path} role="gridcell" id={`${gridId}-${index}`} aria-selected={index === active}
                  aria-description={count ? `${count} 个文件有改动` : undefined}
                  aria-current={current ? 'page' : undefined} title={item.path} ref={index === active ? activeCell : undefined}
                  className="project-picker-item" onMouseDown={event => event.preventDefault()} onClick={() => onChoose(item.path)}
                  onContextMenu={event => onContextMenu(item, event, picker.current)}>
                  <span className="repository-item-initial" aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="project-picker-info">
                    <strong>{item.name}</strong>
                    <small>{item.path}</small>
                  </div>
                  {isWorkspacePinned(organization, item.path) && <IconPinFilled size={13} aria-label="已置顶" />}
                  {current && <IconCheck size={16} aria-label="当前项目" />}
                  {count && <span className="repository-change-count" aria-hidden="true">{count}</span>}
                </div>;
              })}
            </div>)}
        </div>)}
    </div>
    {!matches.length && <div className="project-picker-empty">没有匹配的项目</div>}
  </div>;
}
