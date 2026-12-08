import { useState } from 'react';
import { IconCheck, IconPencil, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import {
  MAX_WORKSPACE_GROUP_NAME_LENGTH, WORKSPACE_GROUP_COLORS, WORKSPACE_GROUP_COLOR_LABELS,
  type WorkspaceGroup, type WorkspaceGroupColor, type WorkspaceOrganization,
} from '../services/workspaceOrganization';
import type { RecentRepository } from '../services/useRepository';
import { Dialog } from './Dialog';
import './workspace-groups.css';

interface WorkspaceGroupsDialogProps {
  organization: WorkspaceOrganization;
  workspaces: readonly RecentRepository[];
  onCreate: (name: string, color: WorkspaceGroupColor) => string | null;
  onUpdate: (id: string, patch: { name?: string; color?: WorkspaceGroupColor }) => string | null;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function WorkspaceGroupsDialog({
  organization, workspaces, onCreate, onUpdate, onDelete, onClose,
}: WorkspaceGroupsDialogProps) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<WorkspaceGroupColor>('blue');
  const [createError, setCreateError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState<WorkspaceGroupColor>('blue');
  const [editError, setEditError] = useState('');

  const counts = new Map<string, number>();
  for (const item of workspaces) {
    const id = organization.groupByPath[item.path];
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  function submitCreate() {
    const error = onCreate(name, color);
    if (error) {
      setCreateError(error);
      return;
    }
    setName('');
    setCreateError('');
  }

  function startEdit(group: WorkspaceGroup) {
    setEditingId(group.id);
    setEditName(group.name);
    setEditColor(group.color);
    setEditError('');
  }

  function submitEdit(id: string) {
    const error = onUpdate(id, { name: editName, color: editColor });
    if (error) {
      setEditError(error);
      return;
    }
    setEditingId(null);
    setEditError('');
  }

  return <Dialog title="管理项目分组" className="workspace-groups-dialog" onClose={onClose}>
    <p className="dialog-description">按个人、公司或业务线整理项目列表。右键顶部项目卡片可快速置顶或分配分组，删除分组不会影响本地项目文件。</p>
    <form className="workspace-group-create" onSubmit={event => { event.preventDefault(); submitCreate(); }}>
      <label className="field-label" htmlFor="new-workspace-group">新建分组</label>
      <div className="workspace-group-create-row">
        <input
          id="new-workspace-group"
          className="text-field"
          placeholder="例如：公司、个人、开源"
          maxLength={MAX_WORKSPACE_GROUP_NAME_LENGTH}
          value={name}
          onChange={event => { setName(event.target.value); if (createError) setCreateError(''); }}
        />
        <button type="submit" className="primary-button" disabled={!name.trim()}>
          <IconPlus size={15} aria-hidden="true" />添加分组
        </button>
      </div>
      <div className="workspace-group-palette" role="radiogroup" aria-label="选择分组颜色">
        {WORKSPACE_GROUP_COLORS.map(swatch => (
          <button
            key={swatch}
            type="button"
            role="radio"
            aria-checked={color === swatch}
            aria-label={`颜色 ${WORKSPACE_GROUP_COLOR_LABELS[swatch]}`}
            className={`workspace-group-swatch ${color === swatch ? 'selected' : ''}`}
            onClick={() => setColor(swatch)}
          >
            <span className="workspace-group-dot" data-color={swatch} aria-hidden="true" />
          </button>
        ))}
      </div>
      {createError && <p className="workspace-group-error" role="alert">{createError}</p>}
    </form>

    <div className="dialog-section-label">已有分组（{organization.groups.length}）</div>
    {organization.groups.length === 0 ? (
      <div className="empty-inline">暂无分组，可在上方新建。</div>
    ) : (
      <div className="workspace-group-list">
        {organization.groups.map(group => {
          const editing = editingId === group.id;
          const count = counts.get(group.id) ?? 0;
          return <div key={group.id} className={`workspace-group-row ${editing ? 'editing' : ''}`}>
            {editing ? (
              <div className="workspace-group-editor">
                <div className="workspace-group-editor-top">
                  <input
                    className="text-field"
                    aria-label={`编辑分组 ${group.name}`}
                    maxLength={MAX_WORKSPACE_GROUP_NAME_LENGTH}
                    value={editName}
                    autoFocus
                    onChange={event => { setEditName(event.target.value); if (editError) setEditError(''); }}
                    onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); submitEdit(group.id); }
                      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditingId(null); setEditError(''); }
                    }}
                  />
                  <button type="button" className="icon-button" aria-label={`保存分组 ${group.name}`} title="保存" onClick={() => submitEdit(group.id)}><IconCheck size={15} /></button>
                  <button type="button" className="icon-button" aria-label="取消编辑分组" title="取消" onClick={() => { setEditingId(null); setEditError(''); }}><IconX size={15} /></button>
                </div>
                <div className="workspace-group-palette" role="radiogroup" aria-label={`编辑分组 ${group.name} 颜色`}>
                  {WORKSPACE_GROUP_COLORS.map(swatch => (
                    <button
                      key={swatch}
                      type="button"
                      role="radio"
                      aria-checked={editColor === swatch}
                      aria-label={`颜色 ${WORKSPACE_GROUP_COLOR_LABELS[swatch]}`}
                      className={`workspace-group-swatch ${editColor === swatch ? 'selected' : ''}`}
                      onClick={() => setEditColor(swatch)}
                    >
                      <span className="workspace-group-dot" data-color={swatch} aria-hidden="true" />
                    </button>
                  ))}
                </div>
                {editError && <p className="workspace-group-error" role="alert">{editError}</p>}
              </div>
            ) : (
              <>
                <span className="workspace-group-dot" data-color={group.color} aria-hidden="true" />
                <div className="workspace-group-meta">
                  <strong>{group.name}</strong>
                  <small>{count} 个项目</small>
                </div>
                <div className="workspace-group-actions">
                  <button type="button" className="icon-button" aria-label={`编辑分组 ${group.name}`} title="编辑分组" onClick={() => startEdit(group)}><IconPencil size={15} /></button>
                  <button type="button" className="icon-button danger-icon" aria-label={`删除分组 ${group.name}`} title="删除分组（组内项目变为未分组）" onClick={() => { if (editingId === group.id) setEditingId(null); onDelete(group.id); }}><IconTrash size={15} /></button>
                </div>
              </>
            )}
          </div>;
        })}
      </div>
    )}
    <div className="dialog-action-row workspace-groups-footer">
      <button type="button" className="primary-button" onClick={onClose}><IconCheck size={16} aria-hidden="true" />完成</button>
    </div>
  </Dialog>;
}
