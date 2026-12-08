import { appStorage } from './storage';
import type { RecentRepository } from './useRepository';

export const WORKSPACE_ORGANIZATION_KEY = 'easygit.workspace-organization.v1';
export const MAX_WORKSPACE_GROUP_NAME_LENGTH = 24;

export const WORKSPACE_GROUP_COLORS = ['emerald', 'blue', 'amber', 'violet', 'rose', 'slate'] as const;
export type WorkspaceGroupColor = (typeof WORKSPACE_GROUP_COLORS)[number];

export const WORKSPACE_GROUP_COLOR_LABELS: Record<WorkspaceGroupColor, string> = {
  emerald: '翠绿',
  blue: '湖蓝',
  amber: '琥珀',
  violet: '紫罗兰',
  rose: '玫红',
  slate: '石板灰',
};

export interface WorkspaceGroup {
  id: string;
  name: string;
  color: WorkspaceGroupColor;
}

export interface WorkspaceOrganization {
  groups: WorkspaceGroup[];
  pinned: string[];
  groupByPath: Record<string, string>;
}

export type WorkspaceFilter = 'all' | 'pinned' | 'ungrouped' | `group:${string}`;

export const DEFAULT_WORKSPACE_GROUPS: readonly WorkspaceGroup[] = [
  { id: 'personal', name: '个人', color: 'emerald' },
  { id: 'company', name: '公司', color: 'blue' },
];

export function defaultWorkspaceOrganization(): WorkspaceOrganization {
  return {
    groups: DEFAULT_WORKSPACE_GROUPS.map(group => ({ ...group })),
    pinned: [],
    groupByPath: {},
  };
}

function isGroupColor(value: unknown): value is WorkspaceGroupColor {
  return typeof value === 'string' && (WORKSPACE_GROUP_COLORS as readonly string[]).includes(value);
}

export function normalizeWorkspaceOrganization(raw: unknown): WorkspaceOrganization {
  if (!raw || typeof raw !== 'object') return defaultWorkspaceOrganization();
  const data = raw as Partial<WorkspaceOrganization>;
  const seenGroupIds = new Set<string>();
  const groups: WorkspaceGroup[] = Array.isArray(data.groups)
    ? data.groups
      .filter((item): item is WorkspaceGroup => Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string'))
      .map(item => ({
        id: item.id.trim(),
        name: item.name.trim().slice(0, MAX_WORKSPACE_GROUP_NAME_LENGTH),
        color: isGroupColor(item.color) ? item.color : 'slate',
      }))
      .filter(item => {
        if (!item.id || !item.name || seenGroupIds.has(item.id)) return false;
        seenGroupIds.add(item.id);
        return true;
      })
    : DEFAULT_WORKSPACE_GROUPS.map(group => ({ ...group }));

  const validGroupIds = new Set(groups.map(group => group.id));
  const seenPinned = new Set<string>();
  const pinned: string[] = Array.isArray(data.pinned)
    ? data.pinned.filter((path): path is string => {
      if (typeof path !== 'string' || !path || seenPinned.has(path)) return false;
      seenPinned.add(path);
      return true;
    })
    : [];

  const groupByPath: Record<string, string> = {};
  if (data.groupByPath && typeof data.groupByPath === 'object') {
    for (const [path, groupId] of Object.entries(data.groupByPath)) {
      if (path && typeof groupId === 'string' && validGroupIds.has(groupId)) {
        groupByPath[path] = groupId;
      }
    }
  }

  return { groups, pinned, groupByPath };
}

export function loadWorkspaceOrganization(): WorkspaceOrganization {
  try {
    const raw = appStorage.getItem(WORKSPACE_ORGANIZATION_KEY);
    if (raw === null) return defaultWorkspaceOrganization();
    return normalizeWorkspaceOrganization(JSON.parse(raw));
  } catch {
    return defaultWorkspaceOrganization();
  }
}

export function saveWorkspaceOrganization(organization: WorkspaceOrganization): void {
  try {
    appStorage.setItem(WORKSPACE_ORGANIZATION_KEY, JSON.stringify(organization));
  } catch { /* optional preference */ }
}

export function isWorkspacePinned(organization: WorkspaceOrganization, path: string): boolean {
  return organization.pinned.includes(path);
}

export function workspaceGroupOf(organization: WorkspaceOrganization, path: string): WorkspaceGroup | null {
  const id = organization.groupByPath[path];
  if (!id) return null;
  return organization.groups.find(group => group.id === id) ?? null;
}

export function togglePinWorkspace(organization: WorkspaceOrganization, path: string): WorkspaceOrganization {
  if (!path) return organization;
  const pinned = organization.pinned.includes(path)
    ? organization.pinned.filter(item => item !== path)
    : [...organization.pinned, path];
  return { ...organization, pinned };
}

export function assignWorkspaceGroup(
  organization: WorkspaceOrganization,
  path: string,
  groupId: string | null,
): WorkspaceOrganization {
  if (!path) return organization;
  if (groupId === null) {
    if (!(path in organization.groupByPath)) return organization;
    const next = { ...organization.groupByPath };
    delete next[path];
    return { ...organization, groupByPath: next };
  }
  if (!organization.groups.some(group => group.id === groupId)) return organization;
  if (organization.groupByPath[path] === groupId) return organization;
  return { ...organization, groupByPath: { ...organization.groupByPath, [path]: groupId } };
}

function validateGroupName(
  groups: readonly WorkspaceGroup[],
  name: string,
  excludeId?: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: '请输入分组名称。' };
  if (trimmed.length > MAX_WORKSPACE_GROUP_NAME_LENGTH) {
    return { ok: false, error: `分组名称不能超过 ${MAX_WORKSPACE_GROUP_NAME_LENGTH} 个字符。` };
  }
  const normalized = trimmed.toLocaleLowerCase();
  if (groups.some(group => group.id !== excludeId && group.name.trim().toLocaleLowerCase() === normalized)) {
    return { ok: false, error: '已存在同名分组，请更换名称。' };
  }
  return { ok: true, value: trimmed };
}

export function createWorkspaceGroup(
  organization: WorkspaceOrganization,
  name: string,
  color: WorkspaceGroupColor,
): { ok: true; organization: WorkspaceOrganization; group: WorkspaceGroup } | { ok: false; error: string } {
  const validated = validateGroupName(organization.groups, name);
  if (!validated.ok) return validated;
  const safeColor: WorkspaceGroupColor = isGroupColor(color) ? color : 'blue';
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `group-${crypto.randomUUID()}`
    : `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const group: WorkspaceGroup = { id, name: validated.value, color: safeColor };
  return {
    ok: true,
    group,
    organization: { ...organization, groups: [...organization.groups, group] },
  };
}

export function updateWorkspaceGroup(
  organization: WorkspaceOrganization,
  id: string,
  patch: { name?: string; color?: WorkspaceGroupColor },
): { ok: true; organization: WorkspaceOrganization; group: WorkspaceGroup } | { ok: false; error: string } {
  const existing = organization.groups.find(group => group.id === id);
  if (!existing) return { ok: false, error: '未找到要修改的分组。' };
  let nextName = existing.name;
  if (patch.name !== undefined) {
    const validated = validateGroupName(organization.groups, patch.name, id);
    if (!validated.ok) return validated;
    nextName = validated.value;
  }
  const nextColor: WorkspaceGroupColor = patch.color && isGroupColor(patch.color) ? patch.color : existing.color;
  const updated: WorkspaceGroup = { ...existing, name: nextName, color: nextColor };
  return {
    ok: true,
    group: updated,
    organization: {
      ...organization,
      groups: organization.groups.map(group => group.id === id ? updated : group),
    },
  };
}

export function deleteWorkspaceGroup(organization: WorkspaceOrganization, id: string): WorkspaceOrganization {
  if (!organization.groups.some(group => group.id === id)) return organization;
  const nextGroupByPath: Record<string, string> = {};
  for (const [path, groupId] of Object.entries(organization.groupByPath)) {
    if (groupId !== id) nextGroupByPath[path] = groupId;
  }
  return {
    ...organization,
    groups: organization.groups.filter(group => group.id !== id),
    groupByPath: nextGroupByPath,
  };
}

export function removeWorkspaceFromOrganization(organization: WorkspaceOrganization, path: string): WorkspaceOrganization {
  const hasPin = organization.pinned.includes(path);
  const hasGroup = path in organization.groupByPath;
  if (!hasPin && !hasGroup) return organization;
  const nextGroupByPath = hasGroup ? { ...organization.groupByPath } : organization.groupByPath;
  if (hasGroup) delete nextGroupByPath[path];
  return {
    ...organization,
    pinned: hasPin ? organization.pinned.filter(item => item !== path) : organization.pinned,
    groupByPath: nextGroupByPath,
  };
}

export function orderWorkspaces(
  available: readonly RecentRepository[],
  sidebarOrder: readonly string[],
  organization: WorkspaceOrganization,
): RecentRepository[] {
  const byPath = new Map(available.map(item => [item.path, item]));
  const baseOrder = [
    ...sidebarOrder.map(path => byPath.get(path)).filter((item): item is RecentRepository => Boolean(item)),
    ...available.filter(item => !sidebarOrder.includes(item.path)),
  ];
  const pinnedSet = new Set(organization.pinned);
  const pinnedItems = organization.pinned
    .map(path => byPath.get(path))
    .filter((item): item is RecentRepository => Boolean(item));
  const regularItems = baseOrder.filter(item => !pinnedSet.has(item.path));
  return [...pinnedItems, ...regularItems];
}

export function matchesWorkspaceFilter(
  organization: WorkspaceOrganization,
  path: string,
  filter: WorkspaceFilter,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'pinned') return organization.pinned.includes(path);
  if (filter === 'ungrouped') return !organization.groupByPath[path];
  if (filter.startsWith('group:')) {
    return organization.groupByPath[path] === filter.slice('group:'.length);
  }
  return true;
}

export function filterWorkspaces(
  workspaces: readonly RecentRepository[],
  organization: WorkspaceOrganization,
  filter: WorkspaceFilter,
): RecentRepository[] {
  if (filter === 'all') return [...workspaces];
  return workspaces.filter(item => matchesWorkspaceFilter(organization, item.path, filter));
}

export function reorderPinnedWorkspaces(
  organization: WorkspaceOrganization,
  visiblePaths: readonly string[],
  fromPath: string,
  toPath: string,
): WorkspaceOrganization {
  if (fromPath === toPath) return organization;
  const currentPinned = [
    ...organization.pinned.filter(path => visiblePaths.includes(path)),
    ...organization.pinned.filter(path => !visiblePaths.includes(path)),
  ];
  const fromIndex = currentPinned.indexOf(fromPath);
  const toIndex = currentPinned.indexOf(toPath);
  if (fromIndex < 0 || toIndex < 0) return organization;
  const next = [...currentPinned];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return { ...organization, pinned: next };
}
