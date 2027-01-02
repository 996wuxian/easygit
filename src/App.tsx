import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowDown, IconCheck, IconChevronDown, IconChevronLeft, IconChevronRight, IconChevronUp, IconCloud, IconColumns2, IconCopy, IconFileCode, IconFolder, IconFolderOpen, IconFolders, IconGitBranch, IconGitCompare, IconHistory, IconKey, IconLayoutGrid, IconGitPullRequest, IconLoader2, IconMoon, IconPalette, IconPinFilled, IconPlus, IconRefresh, IconSearch, IconSettings, IconSun, IconTerminal, IconTextWrap, IconX } from '@tabler/icons-react';
import { WorkspaceGrid, usePanelLayout, PANEL_IDS, PANEL_TITLES, type PanelId } from './layout';
import { ChangesPanel, DiffPanel, BranchesPanel, CommitsPanel, CommitSyncCounts, StashPanel, ActivityPanel, ScriptsPanel, panelIcons } from './components/Panels';
import { WindowControls } from './components/WindowControls';
import { Dialog } from './components/Dialog';
import { RepositoryBar } from './components/RepositoryBar';
import { Sidebar } from './components/Sidebar';
import { RepositoryDirectoryInput } from './components/RepositoryDirectoryInput';
import { DiscardChangesDialog } from './components/DiscardChangesDialog';
import { ConflictResolutionDialog } from './components/diff/ConflictResolutionDialog';
import { DiscardBlockDialog } from './components/diff/DiscardBlockDialog';
import { DiffFileNavigation } from './components/diff/DiffNavigation';
import type { DiffHeaderSummary } from './components/diff/DiffPanel';
import { BranchMergeDialog } from './components/branches/BranchMergeDialog';
import { BranchCompareDialog } from './components/branches/BranchCompareDialog';
import { CreateBranchDialog } from './components/branches/CreateBranchDialog';
import { BranchSearch } from './components/branches/BranchSearch';
import { ChangesSearch } from './components/ChangesSearch';
import { CommitDetailsDialog } from './components/commits/CommitDetailsDialog';
import { CommitSearch } from './components/commits/CommitSearch';
import { branchKey } from './components/commits/useCommitHistory';
import { SelectMenu } from './components/SelectMenu';
import { OperationBanner } from './components/OperationBanner';
import { RemoveWorkspaceDialog } from './components/RemoveWorkspaceDialog';
import { DataStorageDialog } from './components/DataStorageDialog';
import { AutostartSetting } from './components/AutostartSetting';
import { AboutDialog } from './components/AboutDialog';
import { ProjectNotesDialog } from './components/ProjectNotesDialog';
import { WorkspaceGroupsDialog } from './components/WorkspaceGroupsDialog';
import { RepositorySetupDialog } from './components/RepositorySetupDialog';
import { RemotesDialog } from './components/RemotesDialog';
import { ToastStack } from './components/notifications/ToastStack';
import { FileTree } from './components/files/FileTree';
import { getProjectFileChanges, type ProjectFileTarget } from './components/files/fileChanges';
import { FileHistory } from './components/files/FileHistory';
import { FileEditorDialog } from './components/files/FileEditorDialog';
import { useFileEditor } from './components/files/useFileEditor';
import { useFileEditorWindow } from './components/files/useFileEditorWindow';
import { DocumentScope } from './components/DocumentScope';
import { confirmPendingChanges } from './services/pendingChanges';
import { project, type FilePosition } from './services/project';
import { APP_VERSION } from './services/appInfo';
import { useAppUpdates } from './services/useAppUpdates';
import { git, invokeCommand, isDesktop, type DiffBlock, type FileHistoryEntry, type GitCommit, type MergePreview } from './services/git';
import { generateCommitMessage, parseGeneratedCommitMessage, type AiCommitSettings } from './services/ai';
import { commitStatus } from './components/commits/model';
import { useRepository, type RecentRepository } from './services/useRepository';
import { AI_SETTINGS_KEY, STORAGE_ERROR_EVENT, appStorage, readAiApiKey, saveAiApiKey } from './services/storage';
import { removeCommitDraft, setCommitDraft, useCommitDraft } from './services/commitDrafts';
import {
  assignWorkspaceGroup, createWorkspaceGroup, deleteWorkspaceGroup, isWorkspacePinned,
  loadWorkspaceOrganization, matchesWorkspaceFilter, orderWorkspaces, removeWorkspaceFromOrganization,
  reorderPinnedWorkspaces, saveWorkspaceOrganization, togglePinWorkspace, updateWorkspaceGroup,
  workspaceGroupOf, type WorkspaceFilter, type WorkspaceGroupColor, type WorkspaceOrganization,
} from './services/workspaceOrganization';

type Modal = 'open' | 'clone' | 'init' | 'remotes' | 'layout' | 'commands' | 'settings' | 'ai-settings' | 'data-settings' | 'about' | 'branches' | 'create-branch' | 'project-notes' | 'workspace-groups' | null;
const SIDEBAR_ORDER_KEY = 'easygit.sidebar-repository-order.v1';
const DEFAULT_AI_SETTINGS: AiCommitSettings = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: '' };
function readSidebarOrder(): string[] { try { const value: unknown = JSON.parse(appStorage.getItem(SIDEBAR_ORDER_KEY) ?? '[]'); return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string') : []; } catch { return []; } }
function readTheme(): 'light' | 'dark' { try { return appStorage.getItem('esaygit.theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } }
function readAiSettings(): AiCommitSettings {
  const apiKey = readAiApiKey();
  try {
    const value: unknown = JSON.parse(appStorage.getItem(AI_SETTINGS_KEY) ?? 'null');
    if (!value || typeof value !== 'object') return { ...DEFAULT_AI_SETTINGS, apiKey };
    const saved = value as Partial<AiCommitSettings>;
    return {
      baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl : DEFAULT_AI_SETTINGS.baseUrl,
      model: typeof saved.model === 'string' ? saved.model : DEFAULT_AI_SETTINGS.model,
      apiKey,
    };
  } catch { return { ...DEFAULT_AI_SETTINGS, apiKey }; }
}

function ChangesPanelWithDraft({ onDraftError, ...props }: Omit<ComponentProps<typeof ChangesPanel>, 'message' | 'onMessageChange'> & {
  onDraftError: (error: unknown) => void;
}) {
  const message = useCommitDraft(props.snapshot.path);
  return <ChangesPanel {...props} message={message} onMessageChange={next => setCommitDraft(props.snapshot.path, next, onDraftError)} />;
}

export default function App({ onReady, nativeFileEditor = false }: { onReady: () => void; nativeFileEditor?: boolean }) {
  const [editorDocument, setEditorDocument] = useState<Document | null>(null);
  const repo = useRepository(onReady, editorDocument);
  const updates = useAppUpdates();
  const panels = usePanelLayout();
  const { snapshot, hasRepository, busy, syncing, notify } = repo;
  const editor = useFileEditor(snapshot, repo.saveFile, editorDocument);
  const [theme, setTheme] = useState(readTheme);
  const editorWindow = useFileEditorWindow(nativeFileEditor, hasRepository && editor.visible, editor.confirming, theme,
    editorDocument, setEditorDocument, editor.close, notify);
  const [fileTreeVersion, setFileTreeVersion] = useState(0);
  const filesRefreshKey = JSON.stringify([snapshot.head, snapshot.files.map(file => file.path), fileTreeVersion]);
  const deleteProjectEntry = async (file: string, directory: boolean) => {
    const repository = snapshot.path;
    const deleted = await repo.deleteProjectEntry(file, directory);
    if (deleted) { editor.deleted(repository, file, directory); setFileTreeVersion(value => value + 1); }
    return deleted;
  };
  const pasteProjectEntries = async (directory: string) => {
    if (await repo.pasteProjectEntries(directory)) setFileTreeVersion(value => value + 1);
  };
  const openFile = (file: string, position?: FilePosition) => {
    if (snapshot.files.some(entry => entry.path === file && entry.conflicted)) void (async () => {
      if (!await confirmPendingChanges()) return;
      await editor.close();
      setConflictFile(file);
      if (nativeFileEditor) await invokeCommand('show_main_window').catch(error => notify(String(error), true));
    })();
    else {
      editorWindow.focus();
      void editor.open(file, position);
    }
  };
  const [aiSettings, setAiSettings] = useState(readAiSettings);
  const [generatingCommitMessage, setGeneratingCommitMessage] = useState(false);
  const [modal, setModal] = useState<Modal>(null);
  const [path, setPath] = useState('');
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const [branchFilter, setBranchFilter] = useState({ path: '', query: '' });
  const [changesFilter, setChangesFilter] = useState({ path: '', query: '' });
  const [commitFilter, setCommitFilter] = useState({ path: '', scope: 'current', query: '' });
  const [changesSearchSignal, setChangesSearchSignal] = useState(0);
  const [branchActionsOpen, setBranchActionsOpen] = useState(false);
  const [scriptCount, setScriptCount] = useState<{ path: string; count: number | null } | null>(null);
  const updateScriptCount = useCallback((path: string, count: number | null) => {
    setScriptCount(current => current?.path === path && current.count === count ? current : { path, count });
  }, []);
  const branchQuery = branchFilter.path === snapshot.path ? branchFilter.query : '';
  const changesQuery = changesFilter.path === snapshot.path ? changesFilter.query : '';
  const commitScope = commitFilter.path === snapshot.path ? commitFilter.scope : 'current';
  const commitQuery = commitFilter.path === snapshot.path ? commitFilter.query : '';
  const [selected, setSelected] = useState<string | null>(snapshot.files[0]?.path ?? null);
  const [staged, setStaged] = useState(false);
  const [diffWrap, setDiffWrap] = useState(false);
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [diffHistoryOpen, setDiffHistoryOpen] = useState(false);
  const [diffHistoryCommit, setDiffHistoryCommit] = useState<{ scope: string; entry: FileHistoryEntry } | null>(null);
  const [diffSummary, setDiffSummary] = useState<DiffHeaderSummary>({ added: 0, removed: 0, combined: false, diff: '', media: false });
  const updateDiffSummary = useCallback((next: DiffHeaderSummary) => {
    setDiffSummary(current => current.added === next.added && current.removed === next.removed && current.combined === next.combined && current.diff === next.diff && current.media === next.media ? current : next);
  }, []);
  const [query, setQuery] = useState('');
  const [selectedCommit, setSelectedCommit] = useState<GitCommit | null>(null);
  const [commitDetailStatus, setCommitDetailStatus] = useState<string | null>(null);
  const [comparingBranches, setComparingBranches] = useState(false);
  const [mergeRequest, setMergeRequest] = useState<{ source: string; target: string; sourceRemote: boolean; targetRemote: boolean } | null>(null);
  const [activeNav, setActiveNav] = useState<PanelId>('changes');
  const [maximizedPanel, setMaximizedPanel] = useState<PanelId | null>(null);
  const [projectFileTarget, setProjectFileTarget] = useState<ProjectFileTarget>();
  const [removal, setRemoval] = useState<{ workspace: RecentRepository; returnToOpen: boolean } | null>(null);
  const [sidebarOrder, setSidebarOrder] = useState(readSidebarOrder);
  const [organization, setOrganization] = useState<WorkspaceOrganization>(loadWorkspaceOrganization);
  const [workspaceFilter, setWorkspaceFilter] = useState<WorkspaceFilter>('all');
  const [discardConfirmation, setDiscardConfirmation] = useState<{ files: string[]; untrackedFiles: string[]; scope: 'file' | 'all' | 'selection'; overlay: boolean } | null>(null);
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const [conflictFile, setConflictFile] = useState<string | null>(null);
  const [blockDiscard, setBlockDiscard] = useState<{ file: string; block: DiffBlock } | null>(null);
  const closeModal = useCallback(() => { setModal(null); setQuery(''); }, []);
  const openRepositoryModal = useCallback(() => { setModal('open'); }, []);
  const openWorkspaceGroupsModal = useCallback(() => { setModal('workspace-groups'); }, []);
  const handleDraftError = useCallback((error: unknown) => { notify(`提交草稿保存失败：${String(error)}`, true); }, [notify]);
  const requestBranchMerge = (source: string, target: string, sourceRemote: boolean, targetRemote: boolean) => { setModal(null); setMergeRequest({ source, target, sourceRemote, targetRemote }); };
  const updateOrganization = useCallback((updater: (current: WorkspaceOrganization) => WorkspaceOrganization) => {
    setOrganization(current => {
      const next = updater(current);
      if (next !== current) saveWorkspaceOrganization(next);
      return next;
    });
  }, []);
  const workspaces = useMemo(() => {
    const available = hasRepository && !repo.recents.some(item => item.path === snapshot.path)
      ? [{ name: snapshot.name, path: snapshot.path }, ...repo.recents] : repo.recents;
    return orderWorkspaces(available, sidebarOrder, organization);
  }, [hasRepository, repo.recents, snapshot.name, snapshot.path, sidebarOrder, organization]);

  const moveWorkspace = useCallback((fromPath: string, toPath: string) => {
    if (fromPath === toPath) return;
    const fromPinned = isWorkspacePinned(organization, fromPath);
    const toPinned = isWorkspacePinned(organization, toPath);
    if (fromPinned !== toPinned) return;
    if (fromPinned) {
      const paths = workspaces.map(item => item.path);
      updateOrganization(current => reorderPinnedWorkspaces(current, paths, fromPath, toPath));
      return;
    }
    setSidebarOrder(current => {
      const availablePaths = workspaces.map(item => item.path);
      const order = [...current.filter(path => availablePaths.includes(path)), ...availablePaths.filter(path => !current.includes(path))];
      const fromIndex = order.indexOf(fromPath);
      const toIndex = order.indexOf(toPath);
      if (fromIndex < 0 || toIndex < 0) return current;
      const [moved] = order.splice(fromIndex, 1);
      order.splice(toIndex, 0, moved);
      try { appStorage.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(order)); } catch { /* optional preference */ }
      return order;
    });
  }, [workspaces, organization, updateOrganization]);

  const handleTogglePin = useCallback((workspace: RecentRepository) => {
    const wasPinned = isWorkspacePinned(organization, workspace.path);
    updateOrganization(current => togglePinWorkspace(current, workspace.path));
    notify(wasPinned ? `已取消置顶 ${workspace.name}` : `已置顶 ${workspace.name}`);
  }, [organization, updateOrganization, notify]);

  const handleAssignGroup = useCallback((workspace: RecentRepository, groupId: string | null) => {
    updateOrganization(current => assignWorkspaceGroup(current, workspace.path, groupId));
    if (groupId === null) {
      notify(`已将 ${workspace.name} 移出分组`);
      return;
    }
    const group = organization.groups.find(item => item.id === groupId);
    if (group) notify(`已将 ${workspace.name} 移入「${group.name}」`);
  }, [organization.groups, updateOrganization, notify]);

  const handleCreateGroup = useCallback((name: string, color: WorkspaceGroupColor): string | null => {
    const result = createWorkspaceGroup(organization, name, color);
    if (!result.ok) return result.error;
    saveWorkspaceOrganization(result.organization);
    setOrganization(result.organization);
    notify(`已新建分组「${result.group.name}」`);
    return null;
  }, [organization, notify]);

  const handleUpdateGroup = useCallback((id: string, patch: { name?: string; color?: WorkspaceGroupColor }): string | null => {
    const result = updateWorkspaceGroup(organization, id, patch);
    if (!result.ok) return result.error;
    saveWorkspaceOrganization(result.organization);
    setOrganization(result.organization);
    notify(`已更新分组「${result.group.name}」`);
    return null;
  }, [organization, notify]);

  const handleDeleteGroup = useCallback((id: string) => {
    const target = organization.groups.find(group => group.id === id);
    if (!target) return;
    updateOrganization(current => deleteWorkspaceGroup(current, id));
    setWorkspaceFilter(current => current === `group:${id}` ? 'all' : current);
    notify(`已删除分组「${target.name}」，原组内项目已变为未分组`);
  }, [organization.groups, updateOrganization, notify]);

  useEffect(() => {
    if (!workspaces.length) return;
    setSidebarOrder(current => {
      const paths = workspaces.map(item => item.path);
      const next = [...current.filter(path => paths.includes(path)), ...paths.filter(path => !current.includes(path))];
      if (next.length === current.length && next.every((path, index) => path === current[index])) return current;
      try { appStorage.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(next)); } catch { /* optional preference */ }
      return next;
    });
  }, [workspaces]);

  const requestRemoval = useCallback((workspace: RecentRepository, returnToOpen = false) => {
    if (busy) return;
    setRemoval({ workspace, returnToOpen });
    setSelectedCommit(null);
    setComparingBranches(false);
    closeModal();
  }, [busy, closeModal]);

  function cancelRemoval() {
    if (removal?.returnToOpen) setModal('open');
    setRemoval(null);
  }
  async function confirmRemoval() {
    if (removal?.workspace.path === snapshot.path && !await confirmPendingChanges()) return;
    if (!removal || !repo.removeWorkspace(removal.workspace)) return;
    updateOrganization(current => removeWorkspaceFromOrganization(current, removal.workspace.path));
    removeCommitDraft(removal.workspace.path, handleDraftError);
    if (snapshot.path === removal.workspace.path) {
      setSelected(null);
      setStaged(false);
      setSelectedCommit(null);
      setActiveNav('changes');
    }
    cancelRemoval();
  }
  function requestDiscard(files: string[], scope: 'file' | 'all' | 'selection', overlay = false) {
    if (busy || !files.length) return;
    const selectedFiles = [...files];
    setDiscardConfirmation({ files: selectedFiles, untrackedFiles: snapshot.files.filter(file => selectedFiles.includes(file.path) && file.untracked).map(file => file.path), scope, overlay });
  }
  async function confirmDiscard() {
    if (!discardConfirmation) return;
    if (await repo.discard(discardConfirmation.files)) setDiscardConfirmation(null);
  }
  function requestBlockDiscard(file: string, block: DiffBlock) {
    if (!busy && !staged && snapshot.files.some(entry => entry.path === file && entry.unstaged && !entry.conflicted)) setBlockDiscard({ file, block });
  }
  async function confirmBlockDiscard() {
    if (blockDiscard && await repo.discardBlock(blockDiscard.file, blockDiscard.block)) setBlockDiscard(null);
  }

  async function generateStagedCommitMessage() {
    const repositoryPath = snapshot.path;
    if (!repositoryPath || busy || generatingCommitMessage) return;
    if (!aiSettings.apiKey.trim()) {
      setModal('ai-settings');
      notify('请先配置 AI API Key。', true);
      return;
    }
    setGeneratingCommitMessage(true);
    try {
      const diff = await git.stagedDiff(repositoryPath);
      const result = await generateCommitMessage(aiSettings, diff);
      const message = parseGeneratedCommitMessage(result);
      setCommitDraft(repositoryPath, message, handleDraftError);
      notify('已生成提交信息');
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), true);
    } finally {
      setGeneratingCommitMessage(false);
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    try { appStorage.setItem('esaygit.theme', theme); } catch { /* optional preference */ }
  }, [theme]);

  useEffect(() => {
    try {
      appStorage.setItem(AI_SETTINGS_KEY, JSON.stringify({ baseUrl: aiSettings.baseUrl, model: aiSettings.model }));
      void saveAiApiKey(aiSettings.apiKey).catch(error => notify(`密钥保存失败：${String(error)}`, true));
    } catch (error) { notify(`AI 设置保存失败：${String(error)}`, true); }
  }, [aiSettings, notify]);

  useEffect(() => {
    const onStorageError = (event: Event) => notify(String((event as CustomEvent<unknown>).detail), true);
    window.addEventListener(STORAGE_ERROR_EVENT, onStorageError);
    return () => window.removeEventListener(STORAGE_ERROR_EVENT, onStorageError);
  }, [notify]);

  useEffect(() => {
    const current = snapshot.files.find(f => f.path === selected);
    if (!current) { const first = snapshot.files[0]; setSelected(first?.path ?? null); setStaged(first?.staged ?? false); }
    else if (staged && !current.staged) setStaged(false);
    else if (!staged && !current.unstaged && current.staged) setStaged(true);
  }, [snapshot, selected]);

  useEffect(() => { setMaximizedPanel(null); setProjectFileTarget(undefined); setHistoryFile(null); setDiffHistoryOpen(false); setDiffHistoryCommit(null); }, [snapshot.path]);

  const handleMaximizedChange = useCallback((id: PanelId | null) => {
    setMaximizedPanel(id);
    setProjectFileTarget(undefined);
    if (id !== 'diff') { setDiffHistoryOpen(false); setDiffHistoryCommit(null); }
    if (id === 'files') void repo.refresh(true);
  }, [repo.refresh]);

  const projectFileChanges = useMemo(() => maximizedPanel === 'files' ? getProjectFileChanges(snapshot.files) : undefined, [maximizedPanel, snapshot.files]);
  const fileChangeTarget = projectFileTarget && projectFileChanges?.paths.includes(projectFileTarget.path) ? projectFileTarget : undefined;
  function moveProjectFileChange(direction: -1 | 1) {
    const paths = projectFileChanges?.paths;
    if (!paths?.length) return;
    setProjectFileTarget(current => {
      const index = current ? paths.indexOf(current.path) : -1;
      const next = index < 0 ? (direction > 0 ? 0 : paths.length - 1) : (index + direction + paths.length) % paths.length;
      return { path: paths[next] };
    });
  }

  const focusPanel = (id: PanelId, maximize = false) => {
    if (!hasRepository) { setModal('open'); return; }
    panels.showPanel(id);
    setActiveNav(id);
    if (maximize) { handleMaximizedChange(id); return; }
    window.setTimeout(() => {
      const node = document.querySelector<HTMLElement>(`[data-eg-panel="${id}"]`);
      node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      node?.classList.add('panel-highlight');
      window.setTimeout(() => node?.classList.remove('panel-highlight'), 1200);
    }, 80);
  };

  const editorModalOpen = editorWindow.inline && editor.visible;
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (editorModalOpen || historyFile || removal || discardConfirmation || conflictFile || blockDiscard || busy && ['clone', 'init', 'remotes'].includes(modal ?? '')) {
        if ((event.ctrlKey || event.metaKey) && ['k', 'o', 'r'].includes(event.key.toLowerCase())) event.preventDefault();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setModal(current => current === 'commands' ? null : 'commands'); setQuery(''); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); setModal('open'); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r') { event.preventDefault(); void repo.refresh(); }
      if (event.key === '/' && !modal && !(event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"]'))) { event.preventDefault(); setChangesSearchSignal(value => value + 1); }
    };
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [modal, busy, editorModalOpen, historyFile, removal, discardConfirmation, conflictFile, blockDiscard, repo.refresh]);

  const actions = useMemo(() => [
    { id: 'open', icon: IconFolderOpen, title: '打开本地仓库', detail: '输入 Git 项目目录', shortcut: 'Ctrl O', run: () => setModal('open') },
    { id: 'clone', icon: IconArrowDown, title: '克隆仓库', detail: '从 HTTPS、SSH 或本地地址下载仓库', shortcut: '', run: () => setModal('clone') },
    { id: 'init', icon: IconPlus, title: '初始化仓库', detail: '为现有项目启用 Git 版本管理', shortcut: '', run: () => setModal('init') },
    { id: 'remotes', icon: IconGitPullRequest, title: '配置远程仓库', detail: '查看、添加或修改远程地址', shortcut: '', run: () => setModal('remotes') },
    { id: 'refresh', icon: IconRefresh, title: '刷新仓库状态', detail: '获取当前工作区的最新状态', shortcut: 'Ctrl R', run: () => { closeModal(); void repo.refresh(); } },
    { id: 'layout', icon: IconLayoutGrid, title: '自定义工作台', detail: '显示、隐藏和重新排列面板', shortcut: '', run: () => setModal('layout') },
    { id: 'workspace-groups', icon: IconFolders, title: '管理项目分组', detail: '创建、编辑或删除个人与公司项目分组', shortcut: '', run: () => setModal('workspace-groups') },
    { id: 'theme', icon: theme === 'light' ? IconMoon : IconSun, title: theme === 'light' ? '切换深色主题' : '切换浅色主题', detail: '界面外观', shortcut: '', run: () => { setTheme(t => t === 'light' ? 'dark' : 'light'); closeModal(); } },
    { id: 'branches', icon: IconGitBranch, title: '切换分支', detail: snapshot.branch, shortcut: '', run: () => setModal('branches') },
    { id: 'files', icon: IconFolder, title: '浏览项目文件', detail: '查看目录和编辑工作区文件', shortcut: '', run: () => { closeModal(); focusPanel('files'); } },
  ].filter(action => hasRepository || !['refresh', 'branches', 'files', 'remotes'].includes(action.id)), [theme, snapshot.branch, hasRepository, repo.refresh, closeModal, panels.layout]);

  const openRepositoryPath = useCallback(async (value: string) => {
    if (await repo.open(value)) {
      setWorkspaceFilter(current => current === 'all' || matchesWorkspaceFilter(organization, value.trim(), current) ? current : 'all');
      setPath(''); closeModal(); setActiveNav('changes');
      setSelectedCommit(null); setCommitDetailStatus(null); setComparingBranches(false); setMergeRequest(null);
    }
  }, [repo.open, closeModal, organization]);
  async function openProjectDirectory(directory = snapshot.path) {
    if (!directory) return;
    try { await git.openDirectory(directory); }
    catch (error) { notify(`无法打开项目文件夹：${String(error)}`, true); }
  }
  async function openProjectTerminal() {
    if (!snapshot.path) return;
    try { await project.openTerminal(snapshot.path); }
    catch (error) { notify(String(error), true); }
  }
  const changedFileCount = useMemo(() => new Set(snapshot.files.map(file => file.path)).size, [snapshot.files]);
  const stagedCount = snapshot.files.filter(f => f.staged).length;
  const changedCount = snapshot.files.filter(f => f.unstaged || f.untracked && !f.staged).length;
  const totalChanges = changedCount + stagedCount;
  const workspaceClean = totalChanges === 0 && !snapshot.operation;
  const mergeDisabled = busy || syncing || Boolean(snapshot.operation);
  const canPush = Boolean(snapshot.remote && snapshot.head && !snapshot.branch.startsWith('detached@') && (!snapshot.hasUpstream || snapshot.ahead > 0));
  const pushTitle = !snapshot.remote ? '请先配置远程仓库' : !snapshot.head ? '请先创建提交' : snapshot.branch.startsWith('detached@') ? '游离 HEAD 状态无法推送' : snapshot.hasUpstream && !snapshot.ahead ? '没有待推送的提交' : snapshot.hasUpstream ? `推送当前分支（${snapshot.ahead} 个待推送提交）` : '首次推送并设置上游分支';
  const renderPanel = (id: PanelId) => {
    switch (id) {
      case 'changes': return <ChangesPanelWithDraft key={snapshot.path} snapshot={snapshot} filter={changesQuery} onDraftError={handleDraftError} notify={notify} selected={selected} selectedStaged={staged} busy={busy} activeOperation={repo.activeOperation} generatingCommitMessage={generatingCommitMessage} onGenerateCommitMessage={() => { void generateStagedCommitMessage(); }} canPush={canPush} pushTitle={pushTitle} onPush={() => { void repo.push(); }} onCancelPush={() => { void repo.cancelPush(); }} onSelect={(file, cached) => { setSelected(file); setStaged(cached); }} onStage={paths => { void repo.stage(paths); }} onUnstage={paths => { void repo.unstage(paths); }} onDiscard={(paths, scope) => requestDiscard(paths, scope)} onHistory={setHistoryFile} onResolveConflict={setConflictFile} onCommit={repo.commit} />;
      case 'diff': return <DiffPanel headerManaged wrap={diffWrap} onWrapChange={setDiffWrap} expanded={diffExpanded} onExpandedChange={setDiffExpanded} historyOpen={diffHistoryOpen} onHistoryOpenChange={setDiffHistoryOpen} historyCommit={diffHistoryCommit} onHistoryCommitChange={setDiffHistoryCommit} onSummaryChange={updateDiffSummary} snapshot={snapshot} selected={selected} staged={staged} onStagedChange={setStaged} onSelectFile={setSelected} notify={notify} busy={busy} onStage={paths => { void repo.stage(paths); }} onUnstage={paths => { void repo.unstage(paths); }} onDiscard={(paths, scope) => requestDiscard(paths, scope, true)} onResolveConflict={setConflictFile} onDiscardBlock={requestBlockDiscard} />;
      case 'branches': return <BranchesPanel onBranchAction={repo.manageBranch} notify={repo.notify} searchQuery={branchQuery} snapshot={snapshot} busy={busy} mergeDisabled={mergeDisabled} onMergeRequest={requestBranchMerge} onCheckout={(name, remote) => { void repo.checkout(name, remote); }} />;
      case 'commits': return <CommitsPanel key={snapshot.path} headerManaged scope={commitScope} search={commitQuery} snapshot={snapshot} onSelect={commit => { setCommitDetailStatus(null); setSelectedCommit(commit); }} busy={busy} notify={notify} onCherryPick={(commit, head, branch) => repo.cherryPick(snapshot.path, commit.hash, head, branch)} onAction={async (commit, head, branch, action) => {
        const path = snapshot.path;
        const success = await repo.actOnCommit(commit.hash, head, branch, action);
        if (success && action !== 'revert') setCommitDraft(path, commit.subject, handleDraftError);
        if (!success) await repo.refresh(true);
        return success;
      }} />;
      case 'stash': return <StashPanel key={snapshot.path} snapshot={snapshot} busy={busy} onSave={repo.saveStash} onAction={repo.actOnStash} />;
      case 'activity': return <ActivityPanel activities={repo.activities} />;
      case 'scripts': return <ScriptsPanel key={snapshot.path} snapshot={snapshot} notify={notify} onCountChange={updateScriptCount} />;
      case 'files': return <FileTree key={snapshot.path} repository={snapshot.path} files={snapshot.files} revealChanges={maximizedPanel === 'files'} showRootPaste={maximizedPanel === 'files'} changeTarget={fileChangeTarget} refreshKey={filesRefreshKey} revision={snapshot.revision} selected={editor.document?.file} onOpen={openFile} onHistory={setHistoryFile} busy={busy} onDelete={deleteProjectEntry} onPaste={pasteProjectEntries} notify={notify} />;
    }
  };

  const diffFiles = useMemo(() => snapshot.files.filter(file => staged ? file.staged : file.unstaged || file.untracked || file.conflicted), [snapshot.files, staged]);
  const diffScope = JSON.stringify([snapshot.path, selected, staged]);
  const viewingDiffHistory = Boolean(selected && diffHistoryCommit?.scope === diffScope);
  const diffPanelHeading = <div className="diff-toolbar-main diff-header-toolbar">
    <div className="segmented"><button className={!viewingDiffHistory && !staged ? 'active' : ''} onClick={() => { setDiffHistoryCommit(null); setStaged(false); }}>工作区</button><button className={!viewingDiffHistory && staged ? 'active' : ''} onClick={() => { setDiffHistoryCommit(null); setStaged(true); }}>暂存区</button></div>
    <div className="diff-file-path"><IconFileCode size={14} aria-hidden="true" /><span className="diff-file-name" title={selected ?? '选择一个文件以查看更改'}>{selected ? selected.split('/').pop() : '选择文件'}</span><DiffFileNavigation files={diffFiles} selected={selected} onSelect={setSelected} /></div>
  </div>;

  const projectFileHeading = projectFileChanges && <div className="project-file-changes">
    <span role="status">{projectFileChanges.count ? `· ${projectFileChanges.count} 个文件修改` : '暂无文件变更'}</span>
    {projectFileChanges.count > 0 && <div className="project-file-change-navigation" role="group" aria-label="变更文件定位" title={projectFileChanges.paths.length ? undefined : '已删除的文件可在工作区变更中查看'}>
      <button type="button" className="icon-button" aria-label="上一个变更文件" title="上一个变更文件" disabled={!projectFileChanges.paths.length} onClick={() => moveProjectFileChange(-1)}><IconChevronUp size={15} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label="下一个变更文件" title="下一个变更文件" disabled={!projectFileChanges.paths.length} onClick={() => moveProjectFileChange(1)}><IconChevronDown size={15} aria-hidden="true" /></button>
    </div>}
    <span className="eg-sr-only" role="status">{fileChangeTarget?.path}</span>
  </div>;

  return <div className="app-shell">
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        <img className="titlebar-wordmark" src="/brand/easygit-wordmark.png" alt="easygit" draggable={false} />
      </div>
      <div className="titlebar-center" data-tauri-drag-region aria-label={hasRepository ? '当前项目与分支' : '未打开项目'} title={hasRepository ? `${snapshot.name} / ${snapshot.branch || '尚无分支'}` : undefined}>
        {hasRepository && <><IconFolder size={15} />
        <span className="titlebar-project" data-tauri-drag-region>{snapshot.name}</span>
        <span className="titlebar-separator" data-tauri-drag-region>/</span>
        <IconGitBranch size={15} />
        <span className="titlebar-branch" data-tauri-drag-region>{snapshot.branch || '尚无分支'}</span></>}
      </div>
      <WindowControls />
    </header>

    <Sidebar activePanel={activeNav} hasRepository={hasRepository} notesOpen={modal === 'project-notes'} theme={theme}
      onHome={() => { setActiveNav('changes'); document.querySelector('.main-scroll')?.scrollTo({ top: 0, behavior: 'smooth' }); }}
      onSelectPanel={focusPanel} onOpen={setModal} onToggleTheme={() => setTheme(t => t === 'light' ? 'dark' : 'light')} />

    <div className="workspace-pane">
      <RepositoryBar
        workspaces={workspaces}
        selectedPath={snapshot.path}
        selectedCount={changedFileCount}
        busy={busy && repo.activeOperation?.kind !== 'open'}
        organization={organization}
        filter={workspaceFilter}
        onFilterChange={setWorkspaceFilter}
        onTogglePin={handleTogglePin}
        onAssignGroup={handleAssignGroup}
        onOpenDirectory={openProjectDirectory}
        onManageGroups={openWorkspaceGroupsModal}
        onOpen={openRepositoryPath}
        onRemove={requestRemoval}
        onAdd={openRepositoryModal}
        onMove={moveWorkspace}
        actions={<>
          <button className="icon-button topbar-search" aria-label="搜索命令" title="搜索命令或操作 · Ctrl K" onClick={() => setModal('commands')}><IconSearch size={16} /></button>
          <button className="primary-button open-repo-button" aria-label="打开项目所在文件夹" title={snapshot.path ? `打开项目所在文件夹：${snapshot.path}` : '请先打开一个项目'} disabled={!hasRepository} onClick={() => { void openProjectDirectory(); }}><IconFolderOpen size={15} /><span>打开文件夹</span></button>
        </>}
      />
      <main className="main-scroll">
      {hasRepository ? <div className="workspace-body">
        <section className="repository-overview" aria-label="当前仓库">
          <button className={`branch-card${workspaceClean ? ' is-clean' : ' has-changes'}`} onClick={() => setModal('branches')} title="切换分支">
            <span className="branch-card-icon" aria-hidden="true"><IconGitBranch size={18} /></span>
            <span className="branch-card-body">
              <span className="branch-card-meta">
                <span className={`status-dot${workspaceClean ? ' is-clean' : ' is-dirty'}`} aria-hidden="true" />
                <span className="branch-card-label">当前分支</span>
                {snapshot.behind > 0 && <span className="branch-sync-pill is-behind">落后 {snapshot.behind}</span>}
                {snapshot.ahead > 0 && <span className="branch-sync-pill is-ahead">领先 {snapshot.ahead}</span>}
              </span>
              <strong>{snapshot.branch || '尚无分支'}</strong>
            </span>
            <span className="branch-card-chevron" aria-hidden="true"><IconChevronDown size={15} /></span>
          </button>
          <div className={`metric-card${changedCount > 0 ? ' is-warning' : ''}`}>
            <div className="metric-card-top">
              <span className="metric-label"><span className="status-dot" aria-hidden="true" />未暂存</span>
              <strong>{changedCount}</strong>
            </div>
          </div>
          <div className={`metric-card${stagedCount > 0 ? ' is-success' : ''}`}>
            <div className="metric-card-top">
              <span className="metric-label"><span className="status-dot" aria-hidden="true" />已暂存</span>
              <strong>{stagedCount}</strong>
            </div>
          </div>
          <div className={`metric-card${snapshot.ahead > 0 ? ' is-accent' : ''}`}>
            <div className="metric-card-top">
              <span className="metric-label"><span className="status-dot" aria-hidden="true" />待推送</span>
              <strong>{snapshot.ahead}</strong>
            </div>
          </div>
        </section>

        <OperationBanner key={snapshot.path} snapshot={snapshot} busy={busy} onAction={repo.actOnOperation} />

<WorkspaceGrid panelTitles={{ commits: <><span>{PANEL_TITLES.commits}</span><CommitSyncCounts snapshot={snapshot} /></>, scripts: scriptCount?.path === snapshot.path && scriptCount.count !== null ? `项目脚本 · ${scriptCount.count}` : PANEL_TITLES.scripts }} panelHeadingExtras={{ diff: diffPanelHeading, files: projectFileHeading }} layout={panels.layout} maximized={maximizedPanel} onMaximizedChange={handleMaximizedChange} onMove={panels.movePanel} onResize={panels.resizePanel} renderPanel={renderPanel} panelActions={id => <>
          {id === 'scripts' && navigator.userAgent.includes('Windows') && (
            <button type="button" className="icon-button" aria-label="打开 CMD 终端" title="在项目根目录打开 CMD 终端" onClick={() => { void openProjectTerminal(); }}>
              <IconTerminal size={16} aria-hidden="true" />
            </button>
          )}
          {id === 'changes' && <><span className="panel-count">{snapshot.files.length}</span><ChangesSearch key={snapshot.path} query={changesQuery} onQueryChange={query => setChangesFilter({ path: snapshot.path, query })} openSignal={changesSearchSignal} /></>}{id === 'diff' && <div className="diff-tools">{!diffSummary.media && <>{!diffSummary.combined && <><span className="diff-add">+{diffSummary.added}</span><span className="diff-remove">−{diffSummary.removed}</span></>}<i /><button className={`icon-button ${diffWrap ? 'active' : ''}`} aria-label="切换代码自动换行" title="自动换行" onClick={() => setDiffWrap(value => !value)}><IconTextWrap size={16} /></button><button className="icon-button" disabled={!diffSummary.diff} title="复制 diff" aria-label="复制 diff" onClick={() => { void navigator.clipboard.writeText(diffSummary.diff).then(() => notify('Diff 已复制')).catch(() => notify('无法访问剪贴板', true)); }}><IconCopy size={16} /></button></>}{maximizedPanel === 'diff' ? <button type="button" className={`diff-history-toggle ${diffHistoryOpen ? 'active' : ''}`} aria-pressed={diffHistoryOpen} aria-label="文件历史" title="查看当前文件的历史改动" disabled={!selected} onClick={() => setDiffHistoryOpen(open => !open)}><IconHistory size={15} aria-hidden="true" /><span>文件历史</span></button> : <button type="button" className={`icon-button ${diffHistoryOpen ? 'active' : ''}`} aria-pressed={diffHistoryOpen} aria-label="文件历史" title="查看当前文件的历史改动" disabled={!selected} onClick={() => setDiffHistoryOpen(open => !open)}><IconHistory size={16} /></button>}<button className="icon-button" aria-label={diffSummary.media ? '展开媒体预览' : '展开代码差异'} title={diffSummary.media ? '全屏媒体预览' : '全屏左右比对'} disabled={!selected} onClick={() => setDiffExpanded(true)}><IconColumns2 size={16} /></button></div>}{id === 'commits' && <div className="commit-header-tools"><SelectMenu className="history-branch-select history-header-select" label="历史分支" listLabel="选择历史分支" value={commitScope} onChange={scope => setCommitFilter({ path: snapshot.path, scope, query: commitQuery })} options={[{ value: 'current', label: '当前分支与上游', icon: <IconHistory size={15} aria-hidden="true" /> }, ...snapshot.branches.map(branch => ({ value: branchKey(branch), label: `${branch.remote ? '远程' : '本地'} · ${branch.name}`, icon: branch.remote ? <IconCloud size={15} aria-hidden="true" /> : <IconGitBranch size={15} aria-hidden="true" /> }))]} /><CommitSearch key={snapshot.path} query={commitQuery} onQueryChange={query => setCommitFilter({ path: snapshot.path, scope: commitScope, query })} /></div>}{id === 'branches' && <div className="branch-header-tools">{branchActionsOpen && <div className="branch-actions-tray" role="group" aria-label="分支操作"><button className="icon-button" aria-label="配置远程仓库" title="配置远程仓库地址" disabled={busy} onClick={() => setModal('remotes')}><IconSettings size={15} /></button><button className="icon-button" aria-label="对比分支代码" title="对比分支代码" disabled={snapshot.branches.length < 2} onClick={() => setComparingBranches(true)}><IconGitCompare size={15} /></button><BranchSearch key={snapshot.path} query={branchQuery} onQueryChange={query => setBranchFilter({ path: snapshot.path, query })} /><button className="icon-button panel-create-branch-button" aria-label="创建分支" title="基于当前分支创建本地分支" disabled={busy || syncing || Boolean(snapshot.operation) || snapshot.files.some(file => file.conflicted)} onClick={() => setModal('create-branch')}><IconPlus size={16} /></button><button className="icon-button panel-fetch-button" aria-label="获取远程更新" aria-busy={syncing} disabled={busy || syncing || !snapshot.remote} title={syncing ? '正在后台获取远程分支和提交记录' : snapshot.remote ? '获取远程仓库更新' : '请先配置远程仓库'} onClick={() => { void repo.fetch(); }}>{syncing ? <IconRefresh size={15} className="spin" /> : <IconArrowDown size={15} />}</button><button className={`icon-button panel-pull-button${snapshot.behind > 0 ? ' has-updates' : ''}`} aria-label="拉取更新" disabled={busy || syncing || !snapshot.remote || !snapshot.hasUpstream || snapshot.behind === 0 || Boolean(snapshot.operation) || snapshot.files.some(file => file.conflicted)} title={!snapshot.remote ? '请先配置远程仓库' : !snapshot.hasUpstream ? '当前分支尚未设置上游分支' : snapshot.behind === 0 ? '当前分支没有待拉取的提交' : snapshot.operation ? '请先完成当前 Git 操作' : syncing ? '正在获取远程更新' : `合并 ${snapshot.upstream?.name ?? '上游分支'} 的更新`} onClick={() => { void repo.pull(); }}><IconGitPullRequest size={15} /></button></div>}<button type="button" className={`icon-button branch-actions-toggle${branchActionsOpen ? ' active' : ''}${!branchActionsOpen && (branchQuery.trim() || syncing || snapshot.behind > 0) ? ' has-indicator' : ''}`} aria-label={branchActionsOpen ? '收起分支操作' : '展开分支操作'} aria-expanded={branchActionsOpen} title={branchActionsOpen ? '收起分支操作' : '展开分支操作（远程、对比、搜索、新建、获取、拉取）'} onClick={() => setBranchActionsOpen(open => !open)}><IconChevronLeft size={16} /></button></div>}</>} />

        <div className="workspace-footer"><span>{repo.gitVersion || snapshot.gitVersion}</span><span>拖动 <span className="footer-grip">⠿</span> 调整位置 · 拖动边框调整大小<span className="footer-divider">·</span><kbd>Ctrl K</kbd> 命令</span></div>
      </div> : <section className="repository-empty" aria-label="尚未打开仓库">
        <div className="empty-hero-icon" aria-hidden="true"><IconFolderOpen size={30} stroke={1.6} /></div>
        <h1>打开一个仓库</h1>
        <p>选择本地 Git 项目以开始。</p>
        <button className="primary-button empty-primary-action" disabled={busy} onClick={() => setModal('open')}><IconPlus size={16} />打开仓库<kbd>Ctrl O</kbd></button>
        <div className="repository-entry-actions"><button className="secondary-button" disabled={busy} onClick={() => setModal('clone')}><IconArrowDown size={16} />克隆仓库</button><button className="secondary-button" disabled={busy} onClick={() => setModal('init')}><IconGitBranch size={16} />初始化仓库</button></div>
        {repo.recents.length > 0 && <div className="empty-recent-list"><span>最近打开</span>{repo.recents.map(item => <button key={item.path} disabled={busy || !isDesktop()} title={item.path} onClick={() => { void openRepositoryPath(item.path); }}><span className="empty-recent-icon" aria-hidden="true"><IconFolder size={16} /></span><strong>{item.name}</strong><small>{item.path}</small><IconChevronRight size={14} /></button>)}</div>}
      </section>}
      </main>
    </div>

    {modal === 'open' && <Dialog title="打开一个 Git 仓库" onClose={() => { if (!pickingDirectory && !busy) closeModal(); }} className="open-repo-dialog"><div className="open-repo-intro"><span className="dialog-feature-icon"><IconFolderOpen size={26} stroke={1.5} /></span><p>打开本地 Git 项目目录。<br /><strong>支持普通仓库和 worktree。</strong></p></div><form onSubmit={event => { event.preventDefault(); if (!pickingDirectory) void openRepositoryPath(path); }}><label className="field-label" htmlFor="repo-path">仓库目录</label><RepositoryDirectoryInput value={path} onChange={setPath} defaultPath={snapshot.path} busy={busy} onPendingChange={setPickingDirectory} notify={notify} /><p className="field-help">选择或填写包含 .git 的项目目录，也支持 Git worktree。</p>{!isDesktop() && <div className="preview-note">打开本地仓库需要运行 easygit 桌面版。</div>}<button className="primary-button dialog-submit" type="submit" disabled={!path.trim() || busy || pickingDirectory || !isDesktop()}>{busy ? <IconLoader2 size={16} className="spin" /> : <IconFolderOpen size={16} />}打开仓库</button></form><div className="repository-entry-actions"><button className="secondary-button" disabled={busy || pickingDirectory} onClick={() => setModal('clone')}><IconArrowDown size={16} />克隆仓库</button><button className="secondary-button" disabled={busy || pickingDirectory} onClick={() => setModal('init')}><IconGitBranch size={16} />初始化仓库</button></div>{workspaces.length > 0 && <><div className="dialog-section-label">最近打开</div><div className="recent-dialog-list">{workspaces.map(item => { const pinned = isWorkspacePinned(organization, item.path); const group = workspaceGroupOf(organization, item.path); return <div className="recent-dialog-row" key={item.path}><button disabled={busy} onClick={() => { void openRepositoryPath(item.path); }}><IconFolder size={19} /><span><strong className="recent-dialog-title"><span>{item.name}</span>{pinned && <IconPinFilled className="recent-dialog-pin" size={12} aria-label="已置顶" />}{group && <em className="recent-dialog-group"><i className="workspace-group-dot" data-color={group.color} aria-hidden="true" />{group.name}</em>}</strong><small>{item.path}</small></span><IconChevronRight size={16} /></button><button className="icon-button" title="从 easygit 移除工作区" aria-label={`移除工作区 ${item.name}`} disabled={busy} onClick={() => requestRemoval(item, true)}><IconX size={14} /></button></div>; })}</div></>}</Dialog>}

    {modal === 'create-branch' && <CreateBranchDialog base={snapshot.branch} busy={busy} onClose={closeModal} onCreate={repo.createBranch} />}

    {modal === 'layout' && <Dialog title="自定义布局" className="layout-dialog" onClose={closeModal}><p className="dialog-description">选择你需要的面板。拖动标题栏手柄交换位置，拖动右侧、底部边框调整宽高；双击边框恢复默认尺寸。尺寸和布局会自动保存。</p><div className="layout-options">{PANEL_IDS.map(id => { const Icon = panelIcons[id]; const visible = !panels.layout.hidden.includes(id); return <label key={id} className={visible ? 'checked' : ''}><span className="layout-option-icon"><Icon size={20} stroke={1.5} /></span><span><strong>{PANEL_TITLES[id]}</strong><small>{{ changes: '查看文件更改与创建提交', diff: '逐行查看代码差异', branches: '切换、合并与对比分支', commits: '搜索与连续浏览提交', stash: '保存、预览与恢复未完成更改', activity: '跟踪操作结果与错误', scripts: '读取 package.json 脚本并在终端运行', files: '浏览项目目录、查看内容并编辑文件' }[id]}</small></span><input type="checkbox" checked={visible} disabled={visible && panels.visiblePanels.length === 1} onChange={() => panels.togglePanel(id)} /></label>; })}</div><div className="dialog-action-row"><button className="text-button" onClick={() => { panels.resetLayout(); notify('已恢复默认布局'); }}><IconRefresh size={15} />恢复默认布局</button><button className="primary-button" onClick={closeModal}><IconCheck size={16} />完成</button></div></Dialog>}

    {modal === 'commands' && <Dialog title="命令面板" className="command-dialog" onClose={closeModal}><label className="command-search"><IconSearch size={17} /><input aria-label="搜索命令" placeholder="搜索命令…" value={query} onChange={e => setQuery(e.target.value)} autoFocus onKeyDown={e => { if (e.key === 'Enter') actions.find(action => `${action.title}${action.detail}`.includes(query))?.run(); }} /></label><div className="dialog-section-label">快捷操作</div><div className="command-list">{actions.filter(action => `${action.title}${action.detail}`.includes(query)).map(action => <button key={action.id} onClick={action.run}><span className="command-icon"><action.icon size={19} /></span><span><strong>{action.title}</strong><small>{action.detail}</small></span>{action.shortcut && <kbd>{action.shortcut}</kbd>}<IconChevronRight size={14} /></button>)}{!actions.some(action => `${action.title}${action.detail}`.includes(query)) && <div className="empty-inline">没有找到对应命令，试试“布局”或“分支”。</div>}</div><div className="command-footer"><span><kbd>↵</kbd> 执行首个结果</span><span>Ctrl K 打开 / 关闭</span></div></Dialog>}

    {modal === 'branches' && <Dialog title="切换分支" onClose={closeModal}><p className="dialog-description">当前分支：<code>{snapshot.branch}</code></p><BranchesPanel onBranchAction={repo.manageBranch} notify={repo.notify} snapshot={snapshot} busy={busy} mergeDisabled={mergeDisabled} onMergeRequest={requestBranchMerge} onCheckout={(name, remote) => { void repo.checkout(name, remote).then(ok => { if (ok) closeModal(); }); }} /></Dialog>}

    {(modal === 'clone' || modal === 'init') && <RepositorySetupDialog key={modal} mode={modal} defaultPath={snapshot.path} busy={busy} notify={notify} onClose={closeModal} onCreate={async (request, progress, onError) => {
      const success = await repo.setupRepository(request, progress, onError);
      if (success) { setWorkspaceFilter('all'); setPath(''); setActiveNav('changes'); setSelectedCommit(null); setCommitDetailStatus(null); setComparingBranches(false); setMergeRequest(null); }
      return success;
    }} />}
    {modal === 'remotes' && hasRepository && <RemotesDialog key={snapshot.path} path={snapshot.path} busy={busy} syncing={syncing} onSave={repo.configureRemote} onClose={closeModal} />}

    {modal === 'settings' && <Dialog title="偏好设置" onClose={closeModal}>
      <div className="settings-section"><h3><IconPalette size={17} />外观</h3><p>选择界面主题。</p><div className="theme-options"><button className={theme === 'light' ? 'chosen' : ''} onClick={() => setTheme('light')}><span className="theme-preview light-preview"><i /><i /><i /></span><span><IconSun size={16} />浅色{theme === 'light' && <IconCheck size={15} />}</span></button><button className={theme === 'dark' ? 'chosen' : ''} onClick={() => setTheme('dark')}><span className="theme-preview dark-preview"><i /><i /><i /></span><span><IconMoon size={16} />深色{theme === 'dark' && <IconCheck size={15} />}</span></button></div></div>
      <AutostartSetting notify={notify} />
      {hasRepository && <button className="settings-link" onClick={() => setModal('remotes')}><IconGitPullRequest size={19} /><span><strong>远程仓库</strong><small>添加、修改或移除当前项目的远程地址</small></span><IconChevronRight size={17} /></button>}
      <button className="settings-link" onClick={() => setModal('ai-settings')}><IconKey size={19} /><span><strong>AI 提交信息</strong><small>{aiSettings.apiKey ? '已配置第三方 AI 服务' : '配置 API Key，按差异生成提交信息'}</small></span><IconChevronRight size={17} /></button>
      <button className="settings-link" onClick={() => setModal('data-settings')}><IconFolder size={19} /><span><strong>数据存储</strong><small>查看、打开或迁移本机数据目录</small></span><IconChevronRight size={17} /></button>
      <button className="settings-link" onClick={() => setModal('layout')}><IconLayoutGrid size={19} /><span><strong>面板与布局</strong><small>选择面板，自由组织工作台</small></span><IconChevronRight size={17} /></button>
      <button className="about-app" aria-label="关于 easygit 与版本更新" onClick={() => setModal('about')}><img src="/brand/esaygit-icon.png" alt="" /><div><strong>easygit <span>v{APP_VERSION}</span></strong><p>{updates.info?.hasUpdate ? `发现新版本 v${updates.info.latestVersion}` : '关于、下载与版本更新'}</p></div><IconChevronRight size={17} /></button>
    </Dialog>}

    {modal === 'ai-settings' && <Dialog title="AI 提交信息" onClose={closeModal}>
      <p className="dialog-description">配置兼容 OpenAI Chat Completions 的第三方服务。默认使用 DeepSeek；提交信息会按规范生成，例如 <code>feat: 添加功能</code>、<code>docs: 更新说明</code>。设置保存在本机数据目录，API Key 由 Windows 系统加密保存。</p>
      <div className="ai-settings-form">
        <label className="field-label" htmlFor="ai-base-url">API 地址</label>
        <input id="ai-base-url" className="text-field mono" value={aiSettings.baseUrl} placeholder="https://api.deepseek.com" spellCheck={false} onChange={event => setAiSettings(current => ({ ...current, baseUrl: event.target.value }))} />
        <label className="field-label" htmlFor="ai-model">模型名称</label>
        <input id="ai-model" className="text-field mono" value={aiSettings.model} placeholder="deepseek-flash" spellCheck={false} onChange={event => setAiSettings(current => ({ ...current, model: event.target.value }))} />
        <label className="field-label" htmlFor="ai-api-key">API Key</label>
        <input id="ai-api-key" className="text-field mono" type="password" autoComplete="new-password" value={aiSettings.apiKey} placeholder="粘贴第三方服务的 API Key" onChange={event => setAiSettings(current => ({ ...current, apiKey: event.target.value }))} />
      </div>
      <p className="ai-settings-notice">点击生成时，当前仓库的已暂存差异会发送到上述服务以生成提交信息。</p>
      <div className="dialog-action-row"><button className="text-button" onClick={() => setAiSettings(DEFAULT_AI_SETTINGS)}>恢复 DeepSeek 默认值</button><button className="primary-button" onClick={closeModal}><IconCheck size={16} />完成</button></div>
    </Dialog>}

    {modal === 'data-settings' && <DataStorageDialog onClose={closeModal} notify={notify} />}
    {modal === 'about' && <AboutDialog updates={updates} onClose={closeModal} />}
    {modal === 'workspace-groups' && <WorkspaceGroupsDialog organization={organization} workspaces={workspaces} onCreate={handleCreateGroup} onUpdate={handleUpdateGroup} onDelete={handleDeleteGroup} onClose={closeModal} />}
    {modal === 'project-notes' && hasRepository && <ProjectNotesDialog key={snapshot.path} path={snapshot.path} name={snapshot.name} onClose={closeModal} />}
    {editor.visible && hasRepository && (editorDocument || editorWindow.inline) && createPortal(
      <DocumentScope.Provider value={editorDocument}>
        <FileEditorDialog standalone={Boolean(editorDocument)} editor={editor} snapshot={snapshot} busy={busy} refreshKey={filesRefreshKey} onOpen={openFile} onResolveConflict={openFile} onDelete={deleteProjectEntry} onPaste={pasteProjectEntries} notify={notify} />
        {editorDocument && repo.notices.length > 0 && <ToastStack notices={repo.notices} onDismiss={repo.dismissNotice} />}
      </DocumentScope.Provider>, editorDocument?.getElementById('root') ?? document.body)}

    {mergeRequest && <BranchMergeDialog key={`${snapshot.path}:${mergeRequest.sourceRemote}:${mergeRequest.source}:${mergeRequest.targetRemote}:${mergeRequest.target}`} path={snapshot.path} source={mergeRequest.source} sourceRemote={mergeRequest.sourceRemote} target={mergeRequest.target} targetRemote={mergeRequest.targetRemote} busy={busy} hasChanges={snapshot.files.length > 0} operation={snapshot.operation} onClose={() => setMergeRequest(null)} onConfirm={(preview: MergePreview) => repo.merge(preview)} onSelectCommit={commit => { setCommitDetailStatus(`待合并提交 · ${mergeRequest.source} → ${mergeRequest.target}`); setSelectedCommit(commit); }} />}

    {selectedCommit && <CommitDetailsDialog key={`${snapshot.path}:${selectedCommit.hash}`} path={snapshot.path} commit={selectedCommit} status={commitDetailStatus ?? commitStatus(selectedCommit, snapshot.hasUpstream).label} notify={notify} onClose={() => { setSelectedCommit(null); setCommitDetailStatus(null); }} />}
    {comparingBranches && hasRepository && <BranchCompareDialog key={snapshot.path} path={snapshot.path} branches={snapshot.branches} onClose={() => setComparingBranches(false)} />}

    {removal && <RemoveWorkspaceDialog workspace={removal.workspace} busy={busy} onCancel={cancelRemoval} onConfirm={confirmRemoval} />}
    {discardConfirmation && (discardConfirmation.overlay ? createPortal(<DiscardChangesDialog {...discardConfirmation} busy={busy} onCancel={() => { if (!busy) setDiscardConfirmation(null); }} onConfirm={() => { void confirmDiscard(); }} />, document.body) : <DiscardChangesDialog {...discardConfirmation} busy={busy} onCancel={() => { if (!busy) setDiscardConfirmation(null); }} onConfirm={() => { void confirmDiscard(); }} />)}
    {historyFile && hasRepository && createPortal(<Dialog title="文件历史" className="file-editor-dialog" onClose={() => setHistoryFile(null)}>
      <FileHistory snapshot={snapshot} file={historyFile} />
    </Dialog>, document.body)}
    {conflictFile && createPortal(<ConflictResolutionDialog key={`${snapshot.path}:${conflictFile}`} path={snapshot.path} file={conflictFile} operation={snapshot.operation} busy={busy} onResolve={repo.resolveConflict} onClose={() => setConflictFile(null)} />, document.body)}
    {blockDiscard && createPortal(<DiscardBlockDialog {...blockDiscard} untracked={Boolean(snapshot.files.find(file => file.path === blockDiscard.file)?.untracked)} busy={busy} onCancel={() => { if (!busy) setBlockDiscard(null); }} onConfirm={() => { void confirmBlockDiscard(); }} />, document.body)}
    {repo.notices.length > 0 && createPortal(<ToastStack notices={repo.notices} onDismiss={repo.dismissNotice} />, document.body)}
  </div>;
}

