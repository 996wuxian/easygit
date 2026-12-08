// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  WORKSPACE_ORGANIZATION_KEY, assignWorkspaceGroup, createWorkspaceGroup,
  defaultWorkspaceOrganization, deleteWorkspaceGroup, filterWorkspaces,
  loadWorkspaceOrganization, normalizeWorkspaceOrganization, orderWorkspaces,
  removeWorkspaceFromOrganization, reorderPinnedWorkspaces, saveWorkspaceOrganization,
  togglePinWorkspace, updateWorkspaceGroup,
} from './workspaceOrganization';

const workspaces = [
  { name: 'easygit', path: 'X:/personal/easygit' },
  { name: 'doTime', path: 'X:/personal/doTime' },
  { name: 'admin', path: 'X:/company/admin' },
  { name: 'portal', path: 'X:/company/portal' },
];

beforeEach(() => {
  localStorage.clear();
});

describe('workspaceOrganization 数据模型', () => {
  it('首次加载默认预置个人与公司分组，用户清空分组后不再自动恢复', () => {
    const initial = loadWorkspaceOrganization();
    expect(initial.groups.map(group => group.name)).toEqual(['个人', '公司']);

    let cleared = deleteWorkspaceGroup(initial, 'personal');
    cleared = deleteWorkspaceGroup(cleared, 'company');
    saveWorkspaceOrganization(cleared);
    expect(loadWorkspaceOrganization().groups).toEqual([]);
  });

  it('反序列化时清理无效分组引用、重复置顶与非法颜色', () => {
    localStorage.setItem(WORKSPACE_ORGANIZATION_KEY, JSON.stringify({
      groups: [
        { id: 'company', name: '公司', color: 'invalid' },
        { id: 'company', name: '重复', color: 'blue' },
        { id: '', name: '空 ID', color: 'rose' },
      ],
      pinned: [workspaces[0].path, workspaces[0].path, '', 123],
      groupByPath: {
        [workspaces[0].path]: 'company',
        [workspaces[1].path]: 'deleted-group',
      },
    }));
    const loaded = loadWorkspaceOrganization();
    expect(loaded.groups).toEqual([{ id: 'company', name: '公司', color: 'slate' }]);
    expect(loaded.pinned).toEqual([workspaces[0].path]);
    expect(loaded.groupByPath).toEqual({ [workspaces[0].path]: 'company' });
    expect(normalizeWorkspaceOrganization(null).groups.map(g => g.id)).toEqual(['personal', 'company']);
  });

  it('置顶项目始终排在最前并支持置顶区内重排', () => {
    let org = defaultWorkspaceOrganization();
    org = togglePinWorkspace(org, workspaces[3].path);
    org = togglePinWorkspace(org, workspaces[1].path);
    const ordered = orderWorkspaces(workspaces, workspaces.map(w => w.path), org);
    expect(ordered.map(w => w.name)).toEqual(['portal', 'doTime', 'easygit', 'admin']);

    org = reorderPinnedWorkspaces(org, ordered.map(w => w.path), workspaces[1].path, workspaces[3].path);
    const reordered = orderWorkspaces(workspaces, workspaces.map(w => w.path), org);
    expect(reordered.map(w => w.name)).toEqual(['doTime', 'portal', 'easygit', 'admin']);
  });

  it('支持自定义分组增删改校验与按分组/置顶/未分组筛选', () => {
    let org = defaultWorkspaceOrganization();
    expect(createWorkspaceGroup(org, '   ', 'amber').ok).toBe(false);
    expect(createWorkspaceGroup(org, '个人', 'amber').ok).toBe(false);

    const created = createWorkspaceGroup(org, '开源', 'violet');
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    org = created.organization;

    const renamed = updateWorkspaceGroup(org, created.group.id, { name: '开源工具', color: 'amber' });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    org = renamed.organization;
    expect(org.groups.find(g => g.id === created.group.id)).toMatchObject({ name: '开源工具', color: 'amber' });

    org = assignWorkspaceGroup(org, workspaces[0].path, 'personal');
    org = assignWorkspaceGroup(org, workspaces[2].path, 'company');
    org = assignWorkspaceGroup(org, workspaces[3].path, created.group.id);
    org = togglePinWorkspace(org, workspaces[2].path);

    const ordered = orderWorkspaces(workspaces, workspaces.map(w => w.path), org);
    expect(filterWorkspaces(ordered, org, 'pinned').map(w => w.name)).toEqual(['admin']);
    expect(filterWorkspaces(ordered, org, 'group:personal').map(w => w.name)).toEqual(['easygit']);
    expect(filterWorkspaces(ordered, org, 'group:company').map(w => w.name)).toEqual(['admin']);
    expect(filterWorkspaces(ordered, org, 'ungrouped').map(w => w.name)).toEqual(['doTime']);

    // 删除分组后组内项目变为未分组，移出工作区时同步清理置顶与分组
    org = deleteWorkspaceGroup(org, created.group.id);
    expect(org.groupByPath[workspaces[3].path]).toBeUndefined();
    org = removeWorkspaceFromOrganization(org, workspaces[2].path);
    expect(org.pinned).not.toContain(workspaces[2].path);
    expect(org.groupByPath[workspaces[2].path]).toBeUndefined();
  });
});
