import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  IconCheck, IconChevronLeft, IconChevronRight, IconFolder, IconFolderOff, IconFolderOpen, IconFolders,
  IconPin, IconPinFilled, IconPinnedOff, IconPlus, IconSettings, IconTrash, IconX,
} from '@tabler/icons-react';
import type { RecentRepository } from '../services/useRepository';
import { useRepositoryChangeCounts } from '../services/useRepositoryChangeCounts';
import {
  filterWorkspaces, isWorkspacePinned, workspaceGroupOf,
  type WorkspaceFilter, type WorkspaceGroup, type WorkspaceOrganization,
} from '../services/workspaceOrganization';
import { ContextMenu } from './ContextMenu';
import { RepositorySwitcher } from './RepositorySwitcher';
import { SelectMenu, type SelectOption } from './SelectMenu';

type RepositoryPress = {
  path: string; pointerId: number; startX: number; startY: number;
  timer: number; started: boolean; targetPath: string | null; element: HTMLButtonElement;
};

const MANAGE_GROUPS_VALUE = '__manage_workspace_groups__';

interface RepositoryBarProps {
  workspaces: RecentRepository[];
  selectedPath: string;
  selectedCount: number;
  busy: boolean;
  organization: WorkspaceOrganization;
  filter: WorkspaceFilter;
  onFilterChange: (filter: WorkspaceFilter) => void;
  onTogglePin: (workspace: RecentRepository) => void;
  onAssignGroup: (workspace: RecentRepository, groupId: string | null) => void;
  onManageGroups: () => void;
  onOpen: (path: string) => void | Promise<void>;
  onOpenDirectory: (path: string) => void;
  onRemove: (workspace: RecentRepository) => void;
  onAdd: () => void;
  onMove: (fromPath: string, toPath: string) => void;
  actions?: ReactNode;
}

export const RepositoryBar = memo(function RepositoryBar({
  workspaces, selectedPath, selectedCount, busy, organization, filter,
  onFilterChange, onTogglePin, onAssignGroup, onManageGroups,
  onOpen, onOpenDirectory, onRemove, onAdd, onMove, actions,
}: RepositoryBarProps) {
  const changeCounts = useRepositoryChangeCounts(workspaces, selectedPath, selectedCount);
  const [repositoryTooltip, setRepositoryTooltip] = useState<{
    name: string; path: string; pinned: boolean; group: WorkspaceGroup | null; left: number; top: number;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ workspace: RecentRepository; x: number; y: number; container?: HTMLElement | null } | null>(null);
  const [draggingRepository, setDraggingRepository] = useState<string | null>(null);
  const [dropTargetRepository, setDropTargetRepository] = useState<string | null>(null);
  const [repositoryScroll, setRepositoryScroll] = useState({ canLeft: false, canRight: false });
  const repositoryPress = useRef<RepositoryPress | null>(null);
  const suppressRepositoryClick = useRef(false);
  const repositoryListRef = useRef<HTMLDivElement>(null);

  const visibleWorkspaces = useMemo(
    () => filterWorkspaces(workspaces, organization, filter),
    [workspaces, organization, filter],
  );

  const filterOptions = useMemo<SelectOption[]>(() => {
    const pinnedSet = new Set(organization.pinned);
    let pinnedCount = 0;
    let ungroupedCount = 0;
    const groupCounts = new Map<string, number>();
    for (const item of workspaces) {
      if (pinnedSet.has(item.path)) pinnedCount++;
      const groupId = organization.groupByPath[item.path];
      if (groupId) groupCounts.set(groupId, (groupCounts.get(groupId) ?? 0) + 1);
      else ungroupedCount++;
    }
    const options: SelectOption[] = [
      {
        value: 'all',
        label: workspaces.length > 0 ? `全部 · ${workspaces.length}` : '全部',
        icon: <IconFolders size={14} aria-hidden="true" />,
      },
      {
        value: 'pinned',
        label: `已置顶 · ${pinnedCount}`,
        icon: <IconPin size={14} aria-hidden="true" />,
      },
      ...organization.groups.map(group => ({
        value: `group:${group.id}`,
        label: `${group.name} · ${groupCounts.get(group.id) ?? 0}`,
        icon: <span className="workspace-group-dot" data-color={group.color} aria-hidden="true" />,
      })),
      {
        value: 'ungrouped',
        label: `未分组 · ${ungroupedCount}`,
        icon: <IconFolder size={14} aria-hidden="true" />,
      },
      {
        value: MANAGE_GROUPS_VALUE,
        label: '管理分组…',
        icon: <IconSettings size={14} aria-hidden="true" />,
      },
    ];
    return options;
  }, [workspaces, organization]);

  const activeFilterLabel = useMemo(() => {
    if (filter === 'pinned') return '已置顶';
    if (filter === 'ungrouped') return '未分组';
    if (filter.startsWith('group:')) {
      const id = filter.slice('group:'.length);
      return organization.groups.find(group => group.id === id)?.name ?? '该分组';
    }
    return '全部';
  }, [filter, organization.groups]);

  const updateRepositoryScroll = useCallback(() => {
    const list = repositoryListRef.current;
    if (!list) return;
    const next = { canLeft: list.scrollLeft > 1, canRight: list.scrollLeft + list.clientWidth < list.scrollWidth - 1 };
    setRepositoryScroll(current => current.canLeft === next.canLeft && current.canRight === next.canRight ? current : next);
  }, []);

  const ensureSelectedRepositoryVisible = useCallback(() => {
    const list = repositoryListRef.current;
    const entry = list?.querySelector<HTMLElement>('.repository-entry.selected');
    if (!list || !entry || list.clientWidth <= 0) return;
    const padding = 8;
    const left = entry.offsetLeft;
    const right = left + entry.offsetWidth;
    const viewLeft = list.scrollLeft;
    const viewRight = viewLeft + list.clientWidth;
    if (left - padding < viewLeft) {
      list.scrollLeft = Math.max(0, left - padding);
    } else if (right + padding > viewRight) {
      list.scrollLeft = Math.max(0, right + padding - list.clientWidth);
    }
    updateRepositoryScroll();
  }, [updateRepositoryScroll]);

  const hasRepositoryOverflow = repositoryScroll.canLeft || repositoryScroll.canRight;

  function scrollRepositories(direction: -1 | 1) {
    repositoryListRef.current?.scrollBy({ left: direction * 200, behavior: 'smooth' });
  }

  function startRepositoryPress(workspace: RecentRepository, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    if (repositoryPress.current) window.clearTimeout(repositoryPress.current.timer);
    const element = event.currentTarget;
    const press: RepositoryPress = {
      path: workspace.path,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      timer: 0,
      started: false,
      targetPath: workspace.path,
      element,
    };
    repositoryPress.current = press;
    press.timer = window.setTimeout(() => {
      if (repositoryPress.current !== press) return;
      press.started = true;
      setContextMenu(null);
      setRepositoryTooltip(null);
      setDraggingRepository(press.path);
      setDropTargetRepository(press.path);
      try { press.element.setPointerCapture(press.pointerId); } catch { /* pointer may have been cancelled */ }
    }, 360);
  }

  function showRepositoryTooltip(workspace: RecentRepository, target: HTMLButtonElement) {
    if (contextMenu) return;
    const rect = target.getBoundingClientRect();
    setRepositoryTooltip({
      name: workspace.name,
      path: workspace.path,
      pinned: isWorkspacePinned(organization, workspace.path),
      group: workspaceGroupOf(organization, workspace.path),
      left: Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - 272)),
      top: rect.bottom + 8,
    });
  }

  function openContextMenu(workspace: RecentRepository, event: ReactMouseEvent<HTMLElement>, container?: HTMLElement | null) {
    event.preventDefault();
    setRepositoryTooltip(null);
    setContextMenu({ workspace, x: event.clientX, y: event.clientY, container });
  }

  useEffect(() => {
    if (busy) { setRepositoryTooltip(null); setContextMenu(null); }
  }, [busy]);

  useEffect(() => {
    setRepositoryTooltip(null);
  }, [workspaces, organization, filter]);

  useEffect(() => {
    const list = repositoryListRef.current;
    if (!list) return;
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      if (event.deltaY === 0 || Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
      event.preventDefault();
      list.scrollLeft += event.deltaY;
      updateRepositoryScroll();
    };
    list.addEventListener('wheel', onWheel, { passive: false });
    return () => list.removeEventListener('wheel', onWheel);
  }, [updateRepositoryScroll]);

  // 分组会重建 visibleWorkspaces，但不应把用户滚动到的位置拉回当前仓库。
  useEffect(() => {
    if (!selectedPath) return;
    ensureSelectedRepositoryVisible();
    const frame = window.requestAnimationFrame(ensureSelectedRepositoryVisible);
    return () => window.cancelAnimationFrame(frame);
  }, [selectedPath, filter, organization.pinned, hasRepositoryOverflow, ensureSelectedRepositoryVisible]);

  useEffect(() => {
    updateRepositoryScroll();
    const list = repositoryListRef.current;
    if (!list) return;
    let viewportWidth = list.clientWidth;
    const onResize = () => {
      updateRepositoryScroll();
      // 筛选中的项目移出分组时，只有内容宽度变化，保留当前位置。
      if (viewportWidth === list.clientWidth) return;
      viewportWidth = list.clientWidth;
      ensureSelectedRepositoryVisible();
    };
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(onResize);
      observer.observe(list);
      if (list.firstElementChild) observer.observe(list.firstElementChild);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [updateRepositoryScroll, ensureSelectedRepositoryVisible, visibleWorkspaces.length]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const press = repositoryPress.current;
      if (!press || event.pointerId !== press.pointerId) return;
      if (!press.started) {
        if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) > 8) {
          window.clearTimeout(press.timer);
          repositoryPress.current = null;
        }
        return;
      }
      const entry = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-repository-path]');
      const candidate = entry?.dataset.repositoryPath ?? null;
      const samePinSection = candidate !== null
        && isWorkspacePinned(organization, press.path) === isWorkspacePinned(organization, candidate);
      press.targetPath = samePinSection ? candidate : null;
      setDropTargetRepository(press.targetPath);
      event.preventDefault();
    };
    const finish = (event: PointerEvent, cancelled = false) => {
      const press = repositoryPress.current;
      if (!press || event.pointerId !== press.pointerId) return;
      window.clearTimeout(press.timer);
      repositoryPress.current = null;
      if (press.started && !cancelled) {
        suppressRepositoryClick.current = true;
        if (press.targetPath) onMove(press.path, press.targetPath);
        window.setTimeout(() => { suppressRepositoryClick.current = false; }, 0);
      }
      setDraggingRepository(null);
      setDropTargetRepository(null);
    };
    const up = (event: PointerEvent) => finish(event);
    const cancel = (event: PointerEvent) => finish(event, true);
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    return () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      if (repositoryPress.current) {
        window.clearTimeout(repositoryPress.current.timer);
        if (!repositoryPress.current.started) repositoryPress.current = null;
      }
    };
  }, [onMove, organization]);

  const lastPinnedIndex = useMemo(() => {
    let last = -1;
    for (let index = 0; index < visibleWorkspaces.length; index++) {
      if (isWorkspacePinned(organization, visibleWorkspaces[index].path)) last = index;
    }
    return last;
  }, [visibleWorkspaces, organization]);
  const showPinDivider = lastPinnedIndex >= 0 && lastPinnedIndex < visibleWorkspaces.length - 1;

  const menuWorkspace = contextMenu?.workspace ?? null;
  const menuPinned = menuWorkspace ? isWorkspacePinned(organization, menuWorkspace.path) : false;
  const menuGroupId = menuWorkspace ? (organization.groupByPath[menuWorkspace.path] ?? null) : null;

  return <>
    <div className="repository-navigation" aria-label="仓库列表">
      <SelectMenu
        className="repository-group-filter"
        menuClassName="repository-filter-menu"
        label="筛选项目分组"
        listLabel="项目分组"
        value={filter}
        options={filterOptions}
        onChange={value => {
          if (value === MANAGE_GROUPS_VALUE) onManageGroups();
          else onFilterChange(value as WorkspaceFilter);
        }}
      />
      {hasRepositoryOverflow && <button className="repository-scroll-button" title="向左滚动仓库列表" aria-label="向左滚动仓库列表" disabled={!repositoryScroll.canLeft} onClick={() => scrollRepositories(-1)}><IconChevronLeft size={15} /></button>}
      <div className="repository-list-scroll" ref={repositoryListRef} onScroll={updateRepositoryScroll}>
        <div className="repository-list">
          {workspaces.length === 0 && <span className="repository-empty-hint">暂无打开过的项目</span>}
          {workspaces.length > 0 && visibleWorkspaces.length === 0 && (
            <div className="repository-filter-empty">
              <span className="repository-empty-hint">「{activeFilterLabel}」暂无项目，右键项目卡片可快速设置</span>
              <button type="button" className="text-button repository-filter-reset" onClick={() => onFilterChange('all')}>查看全部</button>
            </div>
          )}
          {visibleWorkspaces.map((item, index) => {
            const pinned = isWorkspacePinned(organization, item.path);
            const group = workspaceGroupOf(organization, item.path);
            const selected = selectedPath === item.path;
            const count = changeCounts.get(item.path);
            return <Fragment key={item.path}>
              <div
                className={`repository-entry ${selected ? 'selected' : ''} ${pinned ? 'pinned' : ''} ${draggingRepository === item.path ? 'dragging' : ''} ${dropTargetRepository === item.path && draggingRepository !== item.path ? 'drag-over' : ''}`}
                data-repository-path={item.path}
                data-pinned={pinned ? 'true' : undefined}
                data-group-id={group?.id}
                onContextMenu={event => openContextMenu(item, event)}
              >
                <button
                  className={`repository-item ${selected ? 'selected' : ''}`}
                  aria-label={`打开仓库 ${item.name}`}
                  aria-description={count ? `${count} 个文件有改动` : undefined}
                  aria-current={selected ? 'page' : undefined}
                  aria-describedby={repositoryTooltip?.path === item.path ? 'repository-tooltip' : undefined}
                  disabled={busy}
                  onPointerDown={event => startRepositoryPress(item, event)}
                  onMouseEnter={event => showRepositoryTooltip(item, event.currentTarget)}
                  onMouseLeave={() => setRepositoryTooltip(null)}
                  onFocus={event => showRepositoryTooltip(item, event.currentTarget)}
                  onBlur={() => setRepositoryTooltip(null)}
                  onClick={event => {
                    if (suppressRepositoryClick.current) { event.preventDefault(); suppressRepositoryClick.current = false; return; }
                    void onOpen(item.path);
                  }}
                >
                  <span className="repository-item-initial" aria-hidden="true">
                    {item.name.slice(0, 1).toUpperCase()}
                    {group && <span className="workspace-group-dot repository-entry-group-dot" data-color={group.color} />}
                  </span>
                  {pinned && <IconPinFilled className="repository-pin-badge" size={12} aria-hidden="true" />}
                  <span className="repository-item-name">{item.name}</span>
                  {count && <span className="repository-change-count" aria-hidden="true">{count}</span>}
                </button>
                <button className="repository-remove" aria-label={`移除工作区 ${item.name}`} title="从 easygit 移除工作区" disabled={busy} onClick={() => onRemove(item)}><IconX size={14} /></button>
              </div>
              {showPinDivider && index === lastPinnedIndex && <span className="repository-pin-divider" aria-hidden="true" />}
            </Fragment>;
          })}
        </div>
      </div>
      {hasRepositoryOverflow && <button className="repository-scroll-button" title="向右滚动仓库列表" aria-label="向右滚动仓库列表" disabled={!repositoryScroll.canRight} onClick={() => scrollRepositories(1)}><IconChevronRight size={15} /></button>}
      {workspaces.length > 0 && <RepositorySwitcher workspaces={workspaces} organization={organization} changeCounts={changeCounts}
        selectedPath={selectedPath} busy={busy} onOpen={onOpen} onContextMenu={openContextMenu} />}
      <button className="repository-add-button" title="打开本地仓库 · Ctrl O" aria-label="打开本地仓库" onClick={onAdd}><IconPlus size={16} /></button>
      {actions && <div className="repository-bar-actions">{actions}</div>}
    </div>
    {repositoryTooltip && createPortal(
      <div id="repository-tooltip" className="repository-tooltip" role="tooltip" style={{ left: repositoryTooltip.left, top: repositoryTooltip.top }}>
        <div className="repository-tooltip-header">
          <strong>{repositoryTooltip.name}</strong>
          {repositoryTooltip.pinned && <span className="repository-tooltip-tag pinned"><IconPinFilled size={11} aria-hidden="true" />已置顶</span>}
          {repositoryTooltip.group && <span className="repository-tooltip-tag"><span className="workspace-group-dot" data-color={repositoryTooltip.group.color} aria-hidden="true" />{repositoryTooltip.group.name}</span>}
        </div>
        <small>{repositoryTooltip.path}</small>
      </div>,
      document.body,
    )}
    {contextMenu && menuWorkspace && (
      <ContextMenu x={contextMenu.x} y={contextMenu.y} container={contextMenu.container}
        label={`仓库操作 ${menuWorkspace.name}`} onClose={() => setContextMenu(null)}>
        <div className="context-menu-heading">{menuWorkspace.name}</div>
        <button type="button" role="menuitem" onClick={() => { onTogglePin(menuWorkspace); setContextMenu(null); }}>
          {menuPinned ? <IconPinnedOff size={15} aria-hidden="true" /> : <IconPin size={15} aria-hidden="true" />}
          <span>{menuPinned ? '取消置顶' : '置顶项目'}</span>
        </button>
        <button type="button" role="menuitem" disabled={busy || !menuWorkspace.path}
          onClick={() => { setContextMenu(null); onOpenDirectory(menuWorkspace.path); }}>
          <IconFolderOpen size={15} aria-hidden="true" /><span>打开项目所在位置</span>
        </button>
        <div className="context-menu-divider" role="separator" />
        <div className="context-menu-note">项目分组</div>
        {organization.groups.map(group => {
          const active = menuGroupId === group.id;
          return <button
            key={group.id}
            type="button"
            role="menuitem"
            className={active ? 'context-menu-item-active' : undefined}
            onClick={() => { onAssignGroup(menuWorkspace, active ? null : group.id); setContextMenu(null); }}
          >
            <span className="workspace-group-dot" data-color={group.color} aria-hidden="true" />
            <span className="context-menu-item-label">{group.name}</span>
            {active && <IconCheck className="context-menu-item-check" size={15} aria-hidden="true" />}
          </button>;
        })}
        {menuGroupId && (
          <button type="button" role="menuitem" onClick={() => { onAssignGroup(menuWorkspace, null); setContextMenu(null); }}>
            <IconFolderOff size={15} aria-hidden="true" />
            <span>移出分组</span>
          </button>
        )}
        <button type="button" role="menuitem" onClick={() => { setContextMenu(null); onManageGroups(); }}>
          <IconSettings size={15} aria-hidden="true" />
          <span>管理分组…</span>
        </button>
        <div className="context-menu-divider" role="separator" />
        <button type="button" role="menuitem" className="danger-action" disabled={busy} onClick={() => { setContextMenu(null); onRemove(menuWorkspace); }}>
          <IconTrash size={15} aria-hidden="true" />
          <span>移除工作区</span>
        </button>
      </ContextMenu>
    )}
  </>;
});
