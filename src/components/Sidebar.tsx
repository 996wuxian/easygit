import type { FocusEvent, MouseEvent } from 'react';
import { IconLayoutGrid, IconMoon, IconNotes, IconSettings, IconSun } from '@tabler/icons-react';
import { PANEL_TITLES, type PanelId } from '../layout';
import { useOverflowTooltip } from './OverflowTooltip';
import { panelIcons } from './Panels';

const SIDEBAR_PANELS = ['changes', 'diff', 'branches', 'commits', 'files'] as const;

interface SidebarProps {
  activePanel: PanelId;
  hasRepository: boolean;
  notesOpen: boolean;
  theme: 'light' | 'dark';
  onHome: () => void;
  onSelectPanel: (id: PanelId, maximize: boolean) => void;
  onOpen: (modal: 'project-notes' | 'layout' | 'settings') => void;
  onToggleTheme: () => void;
}

export function Sidebar({ activePanel, hasRepository, notesOpen, theme, onHome, onSelectPanel, onOpen, onToggleTheme }: SidebarProps) {
  const tooltip = useOverflowTooltip({ placement: 'right', className: 'sidebar-tooltip' });
  const tooltipProps = (label: string, title = label) => {
    const show = (event: MouseEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>) => tooltip.show(event.currentTarget, title);
    return {
      'aria-label': label,
      'aria-describedby': title === label ? undefined : tooltip.describedBy(title),
      onMouseEnter: show,
      onMouseLeave: tooltip.hide,
      onFocus: show,
      onBlur: tooltip.hide,
    };
  };
  const themeTitle = theme === 'light' ? '切换深色主题' : '切换浅色主题';

  return <aside className="sidebar" aria-label="工具栏" onClickCapture={tooltip.hide}>
    <button className="rail-brand" {...tooltipProps('返回工作台', 'easygit · 返回工作台')} onClick={onHome}>
      <img src="/brand/esaygit-icon.png" alt="" draggable={false} />
    </button>
    <nav className="main-nav" aria-label="主导航">
      {SIDEBAR_PANELS.map(id => {
        const Icon = panelIcons[id];
        const label = PANEL_TITLES[id];
        const opensDialog = id === 'files';
        return <button key={id} {...tooltipProps(label, opensDialog ? `${label} · 最大化查看` : label)}
          aria-haspopup={opensDialog ? 'dialog' : undefined} aria-current={activePanel === id ? 'page' : undefined}
          className={activePanel === id ? 'active' : ''} onClick={() => onSelectPanel(id, opensDialog)}>
          <Icon size={20} aria-hidden="true" />
        </button>;
      })}
      {hasRepository && <button className={`project-notes-button${notesOpen ? ' active' : ''}`} {...tooltipProps('项目笔记', '项目笔记 · 记录当前项目的事项')}
        aria-haspopup="dialog" onClick={() => onOpen('project-notes')}><IconNotes size={20} aria-hidden="true" /></button>}
    </nav>
    <div className="sidebar-bottom">
      <button className="rail-button" {...tooltipProps('自定义布局')} onClick={() => onOpen('layout')}><IconLayoutGrid size={20} aria-hidden="true" /></button>
      <button className="rail-button" {...tooltipProps(themeTitle)} onClick={onToggleTheme}>
        {theme === 'light' ? <IconMoon size={20} aria-hidden="true" /> : <IconSun size={20} aria-hidden="true" />}
      </button>
      <button className="rail-button" {...tooltipProps('偏好设置')} onClick={() => onOpen('settings')}><IconSettings size={20} aria-hidden="true" /></button>
    </div>
    {tooltip.tooltip}
  </aside>;
}
