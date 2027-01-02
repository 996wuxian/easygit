use serde::Serialize;
mod blame;
mod branches;
mod cherry_pick;
mod commit_actions;
pub use blame::{read_file_blame_managed, BlameState, FileBlame};
pub use branches::{manage_branch, read_branch_info, BranchInfo, BranchRequest};
pub use cherry_pick::cherry_pick;
mod comparison;
mod diff_blocks;
pub use diff_blocks::{discard_diff_block, DiffBlock};
mod conflicts;
mod file_actions;
mod file_search;
mod files;
mod project_paste;
pub use file_actions::{
    copy_project_entry, delete_project_entry, project_entry_path, reveal_project_entry,
    DeletedProjectEntry,
};
pub use file_search::{search_project_files, FileSearchBatch, FileSearchRequest, FileSearchState};
pub use files::{
    list_project_files, read_project_file, save_project_file, ProjectListing, ProjectText,
    SavedProjectText,
};
pub use project_paste::{paste_project_entries, PastedProjectEntries};
#[cfg(test)]
mod conflicts_tests;
pub use commit_actions::{act_on_commit, CommitAction};
pub use conflicts::{read_conflict, resolve_conflict, ConflictFile, ConflictResolution};
#[cfg(test)]
mod checkout_tests;
pub mod file_history;
mod history;
mod media_diff;
pub use media_diff::{read_commit_media, read_file_media, read_history_media, PreviewCopies};
mod inspect;
mod merge;
mod merge_target;
mod operations;
mod setup;
mod stash;
pub use setup::{
    clone_repository, configure_remote, initialize_repository, read_remotes, CloneProgress,
    CloneState, GitRemote, RemoteRequest,
};
#[cfg(test)]
mod workflow_tests;
pub use history::{history_page, HistoryPage, HistoryQuery};
pub use inspect::{
    commit_diff, compare_branches, compare_commits, comparison_diff, RevisionComparison,
};
pub use operations::{act_on_operation, OperationRequest};
pub use stash::{act_on_stash, list_stashes, save_stash, stash_diff, StashAction, StashEntry};
#[cfg(test)]
mod performance_tests;
mod revision;
pub use comparison::{read_file_comparison, FileComparison};
pub use merge::{
    commit_files, merge_branches, preview_merge, MergePreview, MergeRequest, MergeResult,
};
use std::{
    collections::{HashMap, HashSet},
    io::{self, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock, RwLock,
    },
    time::{Duration, Instant},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub git_available: bool,
    pub git_version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    pub old_path: Option<String>,
    pub index_status: String,
    pub worktree_status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
}

#[derive(Debug, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub last_commit_date: Option<String>,
    pub head: Option<String>,
}

#[derive(Debug, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    pub parents: Vec<String>,
    pub refs: Vec<GitCommitRef>,
    pub local: bool,
    pub remote: bool,
}

#[derive(Debug, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitRef {
    pub name: String,
    pub remote: bool,
}

#[derive(Debug, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitUpstream {
    pub name: String,
    pub hash: String,
}

#[derive(Debug, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositorySnapshot {
    pub revision: String,
    pub path: String,
    pub name: String,
    pub branch: String,
    pub head: Option<String>,
    pub git_version: String,
    pub files: Vec<GitFile>,
    pub branches: Vec<GitBranch>,
    pub commits: Vec<GitCommit>,
    pub stash_count: usize,
    pub stash_revision: String,
    pub remote: Option<String>,
    pub has_upstream: bool,
    pub upstream: Option<GitUpstream>,
    pub ahead: usize,
    pub behind: usize,
    pub operation: Option<String>,
    pub operation_token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
    pub snapshot: RepositorySnapshot,
    pub conflicted: bool,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProgress {
    pub phase: String,
    pub percent: Option<u8>,
    pub detail: Option<String>,
}

#[derive(Clone, Default)]
pub struct PushState(Arc<Mutex<HashMap<PathBuf, Arc<AtomicBool>>>>);

pub struct PushTask {
    state: PushState,
    root: PathBuf,
    cancelled: Arc<AtomicBool>,
}

impl PushState {
    pub fn register(&self, root: PathBuf) -> Result<PushTask, String> {
        let mut tasks = self.0.lock().map_err(|_| "推送任务不可用。".to_owned())?;
        if tasks.contains_key(&root) {
            return Err("当前仓库已有推送任务正在进行，请等待完成或取消。".to_owned());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        tasks.insert(root.clone(), cancelled.clone());
        Ok(PushTask {
            state: self.clone(),
            root,
            cancelled,
        })
    }

    pub fn cancel(&self, path: &str) -> Result<(), String> {
        let root = repository_root(path)?;
        if let Some(flag) = self
            .0
            .lock()
            .map_err(|_| "推送任务不可用。".to_owned())?
            .get(&root)
        {
            flag.store(true, Ordering::Relaxed);
        }
        Ok(())
    }
}

impl Drop for PushTask {
    fn drop(&mut self) {
        if let Ok(mut tasks) = self.state.0.lock() {
            tasks.remove(&self.root);
        }
    }
}

type RepoLocks = Mutex<HashMap<PathBuf, Arc<RwLock<()>>>>;
type FetchLocks = Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>;
type RepoRootCache = Mutex<HashMap<PathBuf, Instant>>;
const REPO_ROOT_CACHE_TTL: Duration = Duration::from_secs(60);
static REPO_LOCKS: OnceLock<RepoLocks> = OnceLock::new();
static FETCH_LOCKS: OnceLock<FetchLocks> = OnceLock::new();
static REPO_ROOT_CACHE: OnceLock<RepoRootCache> = OnceLock::new();
static GIT_VERSION: OnceLock<String> = OnceLock::new();
#[cfg(test)]
thread_local! {
    static GIT_COMMAND_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn command(root: Option<&Path>) -> Command {
    let mut command = Command::new("git");
    command
        .arg("--literal-pathspecs")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null());
    if let Some(root) = root {
        command.arg("-C").arg(root);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

enum OutputMode {
    Default,
    Bounded(usize),
    Prefix(usize),
}

const DIFF_LIMIT: usize = 2 * 1024 * 1024;
const STDERR_LIMIT: usize = 1024 * 1024;
pub(super) const NETWORK_TOTAL_TIMEOUT: Duration = Duration::from_secs(30 * 60);
pub(super) const NETWORK_IDLE_TIMEOUT: Duration = Duration::from_secs(120);

fn custom_ssh_configured(root: Option<&Path>) -> bool {
    if std::env::var_os("GIT_SSH_COMMAND").is_some() || std::env::var_os("GIT_SSH").is_some() {
        return true;
    }
    output(root, &["config", "--get", "core.sshCommand"])
        .ok()
        .is_some_and(|result| {
            result.status.success() && !String::from_utf8_lossy(&result.stdout).trim().is_empty()
        })
}

pub(super) fn configure_network_command(root: Option<&Path>, process: &mut Command) {
    process.env("LC_ALL", "C").env("LANG", "C");
    if !custom_ssh_configured(root) {
        let ssh_command = if std::env::var_os("SSH_ASKPASS").is_none()
            && std::env::var_os("SSH_ASKPASS_REQUIRE").is_none()
        {
            "ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=3"
        } else {
            "ssh -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=3"
        };
        process.env("GIT_SSH_COMMAND", ssh_command);
    }
}

fn parse_remote_progress(line: &str) -> Option<RemoteProgress> {
    let trimmed = line.trim_start();
    let normalized = trimmed
        .strip_prefix("remote:")
        .map(str::trim_start)
        .unwrap_or(trimmed);
    let phase = [
        ("Enumerating objects:", "正在统计对象"),
        ("Counting objects:", "正在统计对象"),
        ("Compressing objects:", "正在压缩对象"),
        ("Writing objects:", "正在上传对象"),
        ("Receiving objects:", "正在接收对象"),
        ("Resolving deltas:", "正在处理差异"),
        ("Unpacking objects:", "正在解包对象"),
        ("Updating files:", "正在更新工作区"),
    ]
    .iter()
    .find(|(prefix, _)| normalized.starts_with(prefix))?
    .1;
    let percent = normalized
        .split('%')
        .next()
        .and_then(|part| part.split_whitespace().last())
        .and_then(|number| number.parse::<u8>().ok())
        .filter(|number| *number <= 100);
    let detail = normalized
        .split_once("),")
        .map(|(_, rest)| {
            let text = rest.trim();
            text.strip_suffix(", done.")
                .or_else(|| text.strip_suffix("done."))
                .unwrap_or(text)
                .trim()
        })
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    Some(RemoteProgress {
        phase: phase.into(),
        percent,
        detail,
    })
}

fn format_timeout_detail(message: String, limit: &str) -> String {
    match message.split_once('\n') {
        Some((first, rest)) => format!("{first}（{limit}）\n{rest}"),
        None => format!("{message}（{limit}）"),
    }
}

fn network_output(
    root: &Path,
    args: &[&str],
    cancelled: Option<&AtomicBool>,
    mut progress: Option<&mut dyn FnMut(RemoteProgress)>,
) -> Result<Output, String> {
    #[cfg(test)]
    GIT_COMMAND_COUNT.with(|count| count.set(count.get() + 1));
    let mut process = command(Some(root));
    configure_network_command(Some(root), &mut process);
    process.args(args);
    let mut pending = String::new();
    let mut last: Option<RemoteProgress> = None;
    let mut observer = |bytes: &[u8]| {
        let Some(callback) = progress.as_deref_mut() else {
            return;
        };
        pending.push_str(&String::from_utf8_lossy(bytes));
        while let Some(index) = pending.find(['\r', '\n']) {
            let line: String = pending.drain(..=index).collect();
            if let Some(update) = parse_remote_progress(line.trim()) {
                if last.as_ref() != Some(&update) {
                    callback(update.clone());
                    last = Some(update);
                }
            }
        }
        if pending.len() > 8192 {
            pending.clear();
        }
    };
    let result = crate::process::output_with_network_progress(
        &mut process,
        NETWORK_TOTAL_TIMEOUT,
        NETWORK_IDLE_TIMEOUT,
        cancelled,
        Some(&mut observer),
    );
    result.map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => {
            "未找到 Git，请安装 Git 并确认 git 已加入 PATH。".to_owned()
        }
        std::io::ErrorKind::Interrupted => "操作已取消。".to_owned(),
        std::io::ErrorKind::TimedOut => {
            let message = error.to_string();
            if message.contains("长时间无响应") {
                format_timeout_detail(
                    message,
                    &format!("无响应上限 {} 秒", NETWORK_IDLE_TIMEOUT.as_secs()),
                )
            } else {
                format_timeout_detail(
                    message,
                    &format!("等待上限 {} 分钟", NETWORK_TOTAL_TIMEOUT.as_secs() / 60),
                )
            }
        }
        std::io::ErrorKind::InvalidData => error.to_string(),
        _ => format!("无法启动 Git：{error}"),
    })
}

fn output_mode(root: Option<&Path>, args: &[&str], mode: OutputMode) -> Result<Output, String> {
    let mut command = command(root);
    command.args(args);
    command_output(&mut command, mode)
}

fn command_output(command: &mut Command, mode: OutputMode) -> Result<Output, String> {
    #[cfg(test)]
    GIT_COMMAND_COUNT.with(|count| count.set(count.get() + 1));
    let timeout = Duration::from_secs(60);
    let result = match mode {
        OutputMode::Default => crate::process::output_with_timeout(command, timeout),
        OutputMode::Bounded(limit) => {
            crate::process::output_with_limit(command, timeout, limit, STDERR_LIMIT)
        }
        OutputMode::Prefix(limit) => {
            crate::process::output_with_prefix(command, timeout, limit, STDERR_LIMIT)
        }
    };
    result.map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "未找到 Git，请安装 Git 并确认 git 已加入 PATH。".to_owned()
        } else if error.kind() == std::io::ErrorKind::TimedOut {
            format!("{error}（等待上限 60 秒）")
        } else if error.kind() == std::io::ErrorKind::InvalidData {
            error.to_string()
        } else {
            format!("无法启动 Git：{error}")
        }
    })
}

fn paths_stdin<'a>(paths: impl IntoIterator<Item = &'a str>) -> io::Result<Stdio> {
    // A temporary file avoids blocking on a full stdin pipe.
    let mut input = tempfile::tempfile()?;
    for path in paths {
        input.write_all(path.as_bytes())?;
        input.write_all(&[0])?;
    }
    input.seek(SeekFrom::Start(0))?;
    Ok(Stdio::from(input))
}

fn output(root: Option<&Path>, args: &[&str]) -> Result<Output, String> {
    output_mode(root, args, OutputMode::Default)
}

fn error_text(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if stderr.is_empty() {
        format!("Git 操作失败（退出码 {:?}）", output.status.code())
    } else {
        stderr
    }
}

fn run(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = output(Some(root), args)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(error_text(&output))
    }
}

fn run_mode(root: &Path, args: &[&str], mode: OutputMode) -> Result<Vec<u8>, String> {
    let output = output_mode(Some(root), args, mode)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(error_text(&output))
    }
}

fn run_text(root: &Path, args: &[&str]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&run(root, args)?).trim().to_owned())
}

// Missing refs are expected for unborn branches and absent upstreams. Process
// failures (including timeouts) must still abort the operation.
fn optional_text(root: &Path, args: &[&str]) -> Result<Option<String>, String> {
    let result = output(Some(root), args)?;
    Ok(result
        .status
        .success()
        .then(|| String::from_utf8_lossy(&result.stdout).trim().to_owned()))
}

fn git_version() -> Result<String, String> {
    if let Some(version) = GIT_VERSION.get() {
        return Ok(version.clone());
    }
    let result = output(None, &["--version"])?;
    if !result.status.success() {
        return Err(error_text(&result));
    }
    let version = String::from_utf8_lossy(&result.stdout).trim().to_owned();
    let _ = GIT_VERSION.set(version.clone());
    Ok(version)
}

pub fn bootstrap() -> BootstrapInfo {
    match git_version() {
        Ok(version) => BootstrapInfo {
            git_available: true,
            git_version: Some(version),
            error: None,
        },
        Err(error) => BootstrapInfo {
            git_available: false,
            git_version: None,
            error: Some(error),
        },
    }
}

pub(crate) fn repository_root(path: &str) -> Result<PathBuf, String> {
    let input = Path::new(path);
    if !input.is_dir() {
        return Err("仓库路径不存在，或不是一个文件夹。".to_owned());
    }
    if let Ok(canonical_input) = input.canonicalize() {
        let cached_fresh = REPO_ROOT_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .ok()
            .and_then(|cache| cache.get(&canonical_input).copied())
            .is_some_and(|stored_at| stored_at.elapsed() < REPO_ROOT_CACHE_TTL);
        if cached_fresh && canonical_input.join(".git").exists() {
            return Ok(canonical_input);
        }
        let root = run_text(input, &["rev-parse", "--show-toplevel"])
            .map_err(|error| format!("无法打开 Git 仓库：{error}"))?;
        let canonical_root = PathBuf::from(root)
            .canonicalize()
            .map_err(|error| format!("无法访问仓库路径：{error}"))?;
        if canonical_root == canonical_input && canonical_root.join(".git").exists() {
            if let Ok(mut cache) = REPO_ROOT_CACHE
                .get_or_init(|| Mutex::new(HashMap::new()))
                .lock()
            {
                if cache.len() >= 64 {
                    cache.retain(|_, stored_at| stored_at.elapsed() < REPO_ROOT_CACHE_TTL);
                    if cache.len() >= 64 {
                        cache.clear();
                    }
                }
                cache.insert(canonical_input, Instant::now());
            }
        }
        return Ok(canonical_root);
    }
    let root = run_text(input, &["rev-parse", "--show-toplevel"])
        .map_err(|error| format!("无法打开 Git 仓库：{error}"))?;
    PathBuf::from(root)
        .canonicalize()
        .map_err(|error| format!("无法访问仓库路径：{error}"))
}

/// Fast single-file status lookup that avoids a full working-tree scan unless
/// the file looks like a newly added/untracked entry that could be a rename target.
pub(super) fn file_status(
    root: &Path,
    file: &str,
    need_rename: bool,
) -> Result<Option<GitFile>, String> {
    let single = parse_status(&run(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--",
            file,
        ],
    )?)?;
    let entry = single.into_iter().find(|entry| entry.path == file);
    let maybe_rename = need_rename
        && entry
            .as_ref()
            .is_some_and(|item| item.index_status == "A" || item.worktree_status == "A");
    if !maybe_rename {
        return Ok(entry);
    }
    let full = parse_status(&run(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?)?;
    Ok(full.into_iter().find(|item| item.path == file))
}

fn repository_lock(root: &Path) -> Result<Arc<RwLock<()>>, String> {
    Ok(REPO_LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "仓库锁不可用，请重新启动应用。".to_owned())?
        .entry(root.to_path_buf())
        .or_insert_with(|| Arc::new(RwLock::new(())))
        .clone())
}

fn with_repository<T>(
    path: &str,
    action: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    let root = repository_root(path)?;
    let lock = repository_lock(&root)?;
    let _guard = lock
        .write()
        .map_err(|_| "仓库操作未正常结束，请重新打开仓库。".to_owned())?;
    action(&root)
}

pub(super) fn with_repository_read<T>(
    path: &str,
    action: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    let root = repository_root(path)?;
    let lock = repository_lock(&root)?;
    let _guard = lock
        .read()
        .map_err(|_| "仓库操作未正常结束，请重新打开仓库。".to_owned())?;
    action(&root)
}

fn parse_status(bytes: &[u8]) -> Result<Vec<GitFile>, String> {
    let mut records = bytes.split(|byte| *byte == 0);
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        if record.len() < 4 || record[2] != b' ' {
            return Err("Git 返回了无法识别的文件状态。".to_owned());
        }
        let index = record[0] as char;
        let worktree = record[1] as char;
        let path = std::str::from_utf8(&record[3..])
            .map_err(|_| "当前版本暂不支持非 UTF-8 编码的文件名。".to_owned())?
            .to_owned();
        let old_path = if index == 'R' || index == 'C' || worktree == 'R' || worktree == 'C' {
            let old = records
                .next()
                .ok_or_else(|| "Git 重命名状态缺少原路径。".to_owned())?;
            Some(
                std::str::from_utf8(old)
                    .map_err(|_| "当前版本暂不支持非 UTF-8 编码的文件名。".to_owned())?
                    .to_owned(),
            )
        } else {
            None
        };
        let untracked = index == '?' && worktree == '?';
        let conflicted = index == 'U'
            || worktree == 'U'
            || (index == 'A' && worktree == 'A')
            || (index == 'D' && worktree == 'D');
        files.push(GitFile {
            path,
            old_path,
            index_status: index.to_string(),
            worktree_status: worktree.to_string(),
            staged: !untracked && !conflicted && index != ' ',
            unstaged: untracked || conflicted || worktree != ' ',
            untracked,
            conflicted,
        });
    }
    Ok(files)
}

fn snapshot_files(root: &Path) -> Result<Vec<GitFile>, String> {
    let mut files = parse_status(&run(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?)?;
    let modified = |file: &GitFile| file.worktree_status == "M" && !file.conflicted;
    let modified_paths: Vec<&str> = files
        .iter()
        .filter(|file| modified(file))
        .map(|file| file.path.as_str())
        .collect();
    if modified_paths.is_empty() {
        return Ok(files);
    }
    // Status can flag stale stat data when the worktree is CRLF but the index
    // was last recorded with LF. Diff verifies the content using Git's filters.
    // Limit the check to the modified paths when few files changed so large
    // repositories avoid rescanning the whole working tree.
    let mut diff_args = vec![
        "-c",
        "diff.autorefreshindex=true",
        "diff",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
        "--",
    ];
    let path_bytes: usize = modified_paths.iter().map(|path| path.len() + 1).sum();
    if modified_paths.len() <= 64 && path_bytes <= 8192 {
        diff_args.extend(modified_paths);
    }
    if let Ok(diff) = run(root, &diff_args) {
        let changed: HashSet<_> = diff.split(|byte| *byte == 0).collect();
        files.retain_mut(|file| {
            if modified(file) && !changed.contains(file.path.as_bytes()) {
                file.worktree_status = " ".into();
                file.unstaged = false;
            }
            file.staged || file.unstaged
        });
    }
    Ok(files)
}

fn read_primary_remote(root: &Path) -> Result<Option<String>, String> {
    let output = run_text(root, &["remote", "-v"])?;
    let mut first: Option<String> = None;
    for line in output.lines() {
        let Some((name, rest)) = line.split_once('\t') else {
            continue;
        };
        let Some(url) = rest.strip_suffix(" (fetch)") else {
            continue;
        };
        if name == "origin" {
            return Ok(Some(url.to_owned()));
        }
        if first.is_none() {
            first = Some(url.to_owned());
        }
    }
    Ok(first)
}

fn spawn_snapshot_task<'scope, 'env, T: Send + 'scope>(
    scope: &'scope std::thread::Scope<'scope, 'env>,
    task: impl FnOnce() -> Result<T, String> + Send + 'scope,
) -> std::thread::ScopedJoinHandle<'scope, (Result<T, String>, usize)> {
    scope.spawn(move || {
        #[cfg(test)]
        GIT_COMMAND_COUNT.with(|count| count.set(0));
        let result = task();
        #[cfg(test)]
        let commands = GIT_COMMAND_COUNT.with(|count| count.replace(0));
        #[cfg(not(test))]
        let commands = 0;
        (result, commands)
    })
}

fn join_snapshot_task<T>(
    handle: std::thread::ScopedJoinHandle<'_, (Result<T, String>, usize)>,
    panic_message: &str,
) -> Result<T, String> {
    let (result, commands) = handle.join().map_err(|_| panic_message.to_owned())?;
    #[cfg(test)]
    GIT_COMMAND_COUNT.with(|count| count.set(count.get() + commands));
    #[cfg(not(test))]
    let _ = commands;
    result
}

fn snapshot(root: &Path) -> Result<RepositorySnapshot, String> {
    let dot_git = root.join(".git");
    let direct_git_dir = std::fs::metadata(&dot_git)
        .is_ok_and(|metadata| metadata.is_dir())
        .then_some(dot_git);
    let (files, remote, git_dir, head, branch, branches, upstream, commits, counts, stash_data) =
        std::thread::scope(|scope| {
            let files_task = spawn_snapshot_task(scope, || snapshot_files(root));
            let remote_task = spawn_snapshot_task(scope, || read_primary_remote(root));
            let git_dir_task = direct_git_dir.is_none().then(|| {
                spawn_snapshot_task(scope, || {
                    run_text(root, &["rev-parse", "--absolute-git-dir"]).map(PathBuf::from)
                })
            });
            // Enumerate refs immediately so history, ahead/behind counts, and stash list
            // can start right away and overlap with the slower working-tree status check.
            let branch_data = run_text(
            root,
            &[
                "for-each-ref",
                "--sort=-committerdate",
                "--format=%(refname:short)%00%(HEAD)%00%(refname)%00%(committerdate:iso-strict)%00%(objectname)%00%(upstream)%00%(upstream:short)",
                "refs/heads",
                "refs/remotes",
                "refs/stash",
            ],
        )?;
            let mut has_stash = false;
            let mut branch_refs: Vec<Vec<&str>> = Vec::new();
            for line in branch_data.lines() {
                let fields: Vec<&str> = line.split('\0').collect();
                if fields.len() != 7 {
                    continue;
                }
                if fields[2] == "refs/stash" {
                    has_stash = true;
                    continue;
                }
                branch_refs.push(fields);
            }
            let current = branch_refs.iter().find(|fields| fields[1] == "*");
            let (head, branch) = match current {
                Some(fields) => (
                    Some(fields[4].to_owned()),
                    fields[2]
                        .strip_prefix("refs/heads/")
                        .unwrap_or(fields[0])
                        .to_owned(),
                ),
                None => {
                    // Detached and unborn HEADs do not appear as a current branch ref.
                    let head = optional_text(root, &["rev-parse", "--verify", "HEAD"])?;
                    let branch =
                        optional_text(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])?
                            .unwrap_or_else(|| {
                                head.as_ref()
                                    .map(|hash| format!("detached@{}", &hash[..7]))
                                    .unwrap_or_else(|| "HEAD".to_owned())
                            });
                    (head, branch)
                }
            };
            let mut branches: Vec<GitBranch> = branch_refs
                .iter()
                .filter_map(|fields| {
                    let name = fields[0];
                    if name.ends_with("/HEAD") {
                        return None;
                    }
                    Some(GitBranch {
                        name: name.to_owned(),
                        current: fields[1] == "*",
                        remote: fields[2].starts_with("refs/remotes/"),
                        last_commit_date: (!fields[3].is_empty()).then(|| fields[3].to_owned()),
                        head: Some(fields[4].to_owned()),
                    })
                })
                .collect();
            if head.is_none() && !branches.iter().any(|entry| entry.current) {
                branches.insert(
                    0,
                    GitBranch {
                        name: branch.clone(),
                        current: true,
                        remote: false,
                        last_commit_date: None,
                        head: None,
                    },
                );
            }
            let upstream = match current.filter(|fields| !fields[5].is_empty()) {
                Some(fields) => {
                    let hash = match branch_refs.iter().find(|entry| entry[2] == fields[5]) {
                        Some(reference) => Some(reference[4].to_owned()),
                        // Preserve support for custom fetch mappings outside refs/remotes.
                        None => optional_text(
                            root,
                            &[
                                "rev-parse",
                                "--verify",
                                &format!("{}^{{commit}}", fields[5]),
                            ],
                        )?,
                    };
                    hash.map(|hash| GitUpstream {
                        name: fields[6].to_owned(),
                        hash,
                    })
                }
                None => None,
            };
            let counts_task = upstream.is_some().then(|| {
                spawn_snapshot_task(scope, || {
                    optional_text(
                        root,
                        &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
                    )
                })
            });
            let stash_task = has_stash.then(|| {
                spawn_snapshot_task(scope, || run_text(root, &["stash", "list", "--format=%H"]))
            });
            let commits = history::read_history(root, head.as_deref(), &branch, upstream.as_ref())?;

            let counts = match counts_task {
                Some(task) => {
                    join_snapshot_task(task, "读取分支同步计数失败。")?.unwrap_or_default()
                }
                None => String::new(),
            };
            let stash_data = match stash_task {
                Some(task) => join_snapshot_task(task, "读取仓库暂存记录失败。")?,
                None => String::new(),
            };
            let files = join_snapshot_task(files_task, "读取仓库文件状态失败。")?;
            let remote = join_snapshot_task(remote_task, "读取远程仓库配置失败。")?;
            let git_dir = match (direct_git_dir, git_dir_task) {
                (Some(path), _) => path,
                (None, Some(task)) => join_snapshot_task(task, "读取仓库目录失败。")?,
                (None, None) => unreachable!(),
            };
            Ok::<_, String>((
                files, remote, git_dir, head, branch, branches, upstream, commits, counts,
                stash_data,
            ))
        })?;
    let has_upstream = upstream.is_some();
    let mut counts = counts.split_whitespace();
    let ahead = counts
        .next()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let behind = counts
        .next()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let stash_count = stash_data.lines().count();
    let operation = [
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
        ("BISECT_LOG", "bisect"),
    ]
    .iter()
    .find(|(file, _)| git_dir.join(file).exists())
    .map(|(_, name)| (*name).to_owned());
    let operation_token = operation
        .as_deref()
        .map(|kind| operations::token(&git_dir, kind));
    let display_path = root
        .to_string_lossy()
        .trim_start_matches("\\\\?\\")
        .to_owned();
    let mut snapshot = RepositorySnapshot {
        revision: String::new(),
        name: root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| display_path.clone()),
        path: display_path,
        branch,
        head,
        git_version: git_version()?,
        files,
        branches,
        commits,
        stash_count,
        stash_revision: revision::hash(&stash_data),
        remote,
        has_upstream,
        upstream,
        ahead,
        behind,
        operation,
        operation_token,
    };
    snapshot.revision = revision::fingerprint(root, &git_dir, &snapshot);
    Ok(snapshot)
}

pub fn open_repository(path: &str) -> Result<RepositorySnapshot, String> {
    with_repository_read(path, snapshot)
}

pub fn repository_change_count(path: &str) -> Result<usize, String> {
    // A removed workspace must not silently inherit the enclosing repository's status.
    let root = Path::new(path);
    if !root.is_absolute() || !root.join(".git").exists() {
        return Err("项目目录已不是 Git 仓库。".to_owned());
    }
    with_repository_read(path, |root| {
        let paths: HashSet<_> = snapshot_files(root)?
            .into_iter()
            .map(|file| file.path)
            .collect();
        Ok(paths.len())
    })
}

fn validate_files(files: &[String]) -> Result<(), String> {
    if files.is_empty() {
        return Err("请先选择文件。".to_owned());
    }
    for file in files {
        if file.is_empty()
            || file.contains('\0')
            || Path::new(file).components().any(|part| {
                matches!(
                    part,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err("文件路径必须是仓库中的相对路径。".to_owned());
        }
    }
    Ok(())
}

pub fn open_repository_directory(path: &str) -> Result<(), String> {
    let root = repository_root(path)?;
    #[cfg(windows)]
    let mut opener = {
        use std::os::windows::process::CommandExt;
        let display = root.to_string_lossy();
        let directory = if let Some(unc) = display.strip_prefix("\\\\?\\UNC\\") {
            format!("\\\\{unc}")
        } else {
            display
                .strip_prefix("\\\\?\\")
                .unwrap_or(&display)
                .to_owned()
        };
        let mut command = Command::new("explorer.exe");
        command.arg(directory).creation_flags(0x08000000);
        command
    };
    #[cfg(target_os = "macos")]
    let mut opener = {
        let mut command = Command::new("open");
        command.arg(&root);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut opener = {
        let mut command = Command::new("xdg-open");
        command.arg(&root);
        command
    };
    opener
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法打开系统文件管理器：{error}"))
}

pub fn read_diff(path: &str, file: &str, staged: bool) -> Result<String, String> {
    validate_files(&[file.to_owned()])?;
    with_repository_read(path, |root| {
        let selected = file_status(root, file, true)?;
        if !staged && selected.as_ref().is_some_and(|entry| entry.untracked) {
            let null_file = if cfg!(windows) { "NUL" } else { "/dev/null" };
            let result = output_mode(
                Some(root),
                &[
                    "diff",
                    "--no-index",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--diff-algorithm=myers",
                    "--no-indent-heuristic",
                    "--",
                    null_file,
                    file,
                ],
                OutputMode::Bounded(DIFF_LIMIT),
            )?;
            if result.status.success() || result.status.code() == Some(1) {
                return Ok(String::from_utf8_lossy(&result.stdout).into_owned());
            }
            return Err(error_text(&result));
        }
        let mut args = vec![
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--diff-algorithm=myers",
            "--no-indent-heuristic",
        ];
        if staged {
            args.push("--cached");
        }
        args.extend(["--", file]);
        if let Some(old_path) = selected
            .as_ref()
            .and_then(|entry| entry.old_path.as_deref())
        {
            args.push(old_path);
        }
        let bytes = run_mode(root, &args, OutputMode::Bounded(DIFF_LIMIT))?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
}

pub fn read_staged_diff(path: &str) -> Result<String, String> {
    const MAX_DIFF_CHARS: usize = 30_000;
    with_repository_read(path, |root| {
        // UTF-8 uses at most four bytes per scalar. Retain enough for one
        // extra character so conversion can detect content beyond 30,000;
        // the rest is drained without being buffered by the process reader.
        let bytes = run_mode(
            root,
            &[
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--unified=3",
            ],
            OutputMode::Prefix((MAX_DIFF_CHARS + 1) * 4),
        )?;
        let diff = String::from_utf8_lossy(&bytes).into_owned();
        if diff.chars().count() <= MAX_DIFF_CHARS {
            return Ok(diff);
        }

        let mut bounded: String = diff.chars().take(MAX_DIFF_CHARS).collect();
        bounded.push_str("\n\n[差异内容过长，后续部分已省略]");
        Ok(bounded)
    })
}

fn run_with_paths(
    root: &Path,
    subcommand: &str,
    args: &[&str],
    files: &[String],
) -> Result<(), String> {
    // Keep large selections off the Windows command line.
    let input = paths_stdin(files.iter().map(String::as_str))
        .map_err(|error| format!("无法准备暂存文件列表：{error}"))?;
    let mut git = command(Some(root));
    git.args([subcommand, "--pathspec-from-file=-", "--pathspec-file-nul"])
        .args(args)
        .stdin(input);
    let result = command_output(&mut git, OutputMode::Default)?;
    if !result.status.success() {
        return Err(error_text(&result));
    }
    Ok(())
}

pub fn stage_files(path: &str, files: &[String]) -> Result<RepositorySnapshot, String> {
    validate_files(files)?;
    with_repository(path, |root| {
        run_with_paths(root, "add", &[], files)?;
        snapshot(root)
    })
}

pub fn unstage_files(path: &str, files: &[String]) -> Result<RepositorySnapshot, String> {
    validate_files(files)?;
    with_repository(path, |root| {
        let status = parse_status(&run(root, &["status", "--porcelain=v1", "-z"])?)?;
        let mut paths = files.to_vec();
        for entry in &status {
            if entry.index_status == "R" && files.contains(&entry.path) {
                if let Some(old_path) = &entry.old_path {
                    if !paths.contains(old_path) {
                        paths.push(old_path.clone());
                    }
                }
            }
        }
        let has_head = optional_text(root, &["rev-parse", "--verify", "HEAD"])?.is_some();
        if has_head {
            run_with_paths(root, "reset", &["--quiet", "HEAD", "--"], &paths)?;
        } else {
            run_with_paths(root, "rm", &["--cached", "--quiet", "--force"], &paths)?;
        }
        snapshot(root)
    })
}

pub fn discard_changes(path: &str, files: &[String]) -> Result<RepositorySnapshot, String> {
    validate_files(files)?;
    with_repository(path, |root| {
        let status = parse_status(&run(
            root,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        )?)?;
        let mut tracked = Vec::new();
        let mut untracked = Vec::new();

        for file in files {
            let entry = status
                .iter()
                .find(|entry| entry.path == *file)
                .ok_or_else(|| format!("{file} 已没有未暂存更改，请刷新后重试。"))?;
            if entry.conflicted {
                return Err(format!("{file} 存在合并冲突，请先解决冲突后再撤回。"));
            }
            if !entry.unstaged && !entry.untracked {
                return Err(format!("{file} 已没有未暂存更改，请刷新后重试。"));
            }
            if entry.untracked {
                untracked.push(file.as_str());
            } else if entry.unstaged {
                tracked.push(file.as_str());
            }
        }

        if !tracked.is_empty() {
            let mut args = vec!["restore", "--worktree", "--"];
            args.extend(tracked);
            run(root, &args)?;
        }
        if !untracked.is_empty() {
            let mut args = vec!["clean", "-f", "--"];
            args.extend(untracked);
            run(root, &args)?;
        }
        snapshot(root)
    })
}

pub fn create_commit(path: &str, message: &str) -> Result<RepositorySnapshot, String> {
    if message.trim().is_empty() {
        return Err("请输入提交信息。".to_owned());
    }
    with_repository(path, |root| {
        run(root, &["commit", "-m", message])?;
        snapshot(root)
    })
}

pub fn checkout_branch(
    path: &str,
    branch: &str,
    remote: bool,
) -> Result<RepositorySnapshot, String> {
    with_repository(path, |root| {
        let current = snapshot(root)?;
        if current.operation.is_some() || current.files.iter().any(|file| file.conflicted) {
            return Err("请先完成当前 Git 操作和冲突处理，再切换分支。".to_owned());
        }
        if remote {
            let target = merge_target::resolve_remote_branch(root, branch)?;
            merge_target::prepare_target(root, &current.branch, &target)?;
        } else {
            run(root, &["check-ref-format", "--branch", branch])?;
            run(root, &["switch", "--", branch])?;
        }
        snapshot(root)
    })
}

pub fn create_branch(path: &str, branch: &str) -> Result<RepositorySnapshot, String> {
    let branch = branch.trim();
    if branch.is_empty() {
        return Err("请输入新分支名称。".to_owned());
    }
    with_repository(path, |root| {
        run(root, &["check-ref-format", "--branch", branch])?;
        let current = snapshot(root)?;
        if current.operation.is_some() || current.files.iter().any(|file| file.conflicted) {
            return Err("请先完成当前 Git 操作和冲突处理，再创建分支。".to_owned());
        }
        run(root, &["switch", "-c", branch])?;
        snapshot(root)
    })
}

pub fn fetch_repository_refs(path: &str) -> Result<(), String> {
    let root = repository_root(path)?;
    let remotes = run_text(&root, &["remote"])?;
    if remotes.is_empty() {
        return Err("此仓库尚未配置远程仓库。".to_owned());
    }
    // Serialize concurrent fetches per repository without holding REPO_LOCKS
    // during network I/O, so background fetch cannot block local edits or push.
    let lock = FETCH_LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "远程同步锁不可用，请重新启动应用。".to_owned())?
        .entry(root.clone())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone();
    let _guard = lock
        .lock()
        .map_err(|_| "远程同步未正常结束，请重新打开仓库。".to_owned())?;
    let result = network_output(
        &root,
        &["fetch", "--all", "--prune", "--progress"],
        None,
        None,
    )?;
    if !result.status.success() {
        return Err(error_text(&result));
    }
    Ok(())
}

#[cfg(test)]
pub fn fetch_repository(path: &str) -> Result<RepositorySnapshot, String> {
    fetch_repository_refs(path)?;
    open_repository(path)
}

pub fn pull_repository(path: &str) -> Result<PullResult, String> {
    with_repository(path, |root| {
        let current = snapshot(root)?;
        if current.operation.is_some() || current.files.iter().any(|file| file.conflicted) {
            return Err("请先完成当前 Git 操作和冲突处理，再拉取更新。".to_owned());
        }
        if current.branch.starts_with("detached@") {
            return Err("游离 HEAD 状态无法拉取，请先切换到本地分支。".to_owned());
        }
        if !current.has_upstream {
            return Err("当前分支尚未设置上游分支，无法拉取更新。".to_owned());
        }

        let result = network_output(
            root,
            &["pull", "--no-rebase", "--no-edit", "--progress"],
            None,
            None,
        )?;
        if result.status.success() {
            return Ok(PullResult {
                snapshot: snapshot(root)?,
                conflicted: false,
                error: None,
            });
        }

        let message = error_text(&result);
        let state = snapshot(root)?;
        let conflicted = state.operation.as_deref() == Some("merge")
            && state.files.iter().any(|file| file.conflicted);
        Ok(PullResult {
            snapshot: state,
            conflicted,
            error: (!conflicted).then_some(message),
        })
    })
}

#[cfg(test)]
pub fn push_repository(path: &str) -> Result<RepositorySnapshot, String> {
    push_repository_with_progress(path, None, |_| {})
}

pub fn push_repository_managed(
    state: &PushState,
    path: &str,
    progress: impl FnMut(RemoteProgress),
) -> Result<RepositorySnapshot, String> {
    let root = repository_root(path)?;
    let task = state.register(root)?;
    push_repository_with_progress(path, Some(&task.cancelled), progress)
}

fn push_repository_with_progress(
    path: &str,
    cancelled: Option<&AtomicBool>,
    mut progress: impl FnMut(RemoteProgress),
) -> Result<RepositorySnapshot, String> {
    with_repository(path, |root| {
        let remotes = run_text(root, &["remote"])?;
        let remote = remotes
            .lines()
            .find(|name| *name == "origin")
            .or_else(|| remotes.lines().next())
            .ok_or_else(|| "此仓库尚未配置远程仓库。".to_owned())?;
        if optional_text(root, &["rev-parse", "--verify", "HEAD"])?.is_none() {
            return Err("当前分支还没有提交，无法推送。".to_owned());
        }
        if optional_text(root, &["symbolic-ref", "--quiet", "HEAD"])?.is_none() {
            return Err("游离 HEAD 状态无法推送，请先切换到本地分支。".to_owned());
        }
        let has_upstream = optional_text(
            root,
            &[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                "@{upstream}",
            ],
        )?
        .is_some();
        progress(RemoteProgress {
            phase: "正在连接远程仓库".into(),
            percent: None,
            detail: None,
        });
        let args: Vec<&str> = if has_upstream {
            vec!["push", "--progress"]
        } else {
            vec!["push", "--progress", "--set-upstream", remote, "HEAD"]
        };
        let result =
            network_output(root, &args, cancelled, Some(&mut progress)).map_err(|error| {
                if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                    "已取消推送。".to_owned()
                } else {
                    error
                }
            })?;
        if !result.status.success() {
            return Err(error_text(&result));
        }
        snapshot(root)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    pub(super) fn repo() -> TempDir {
        let directory = tempfile::tempdir().unwrap();
        run(directory.path(), &["init", "-b", "main"]).unwrap();
        // Fixtures use LF unless a test explicitly exercises CRLF conversion.
        run(directory.path(), &["config", "core.autocrlf", "false"]).unwrap();
        run(directory.path(), &["config", "user.name", "esaygit test"]).unwrap();
        run(
            directory.path(),
            &["config", "user.email", "test@esaygit.local"],
        )
        .unwrap();
        run(directory.path(), &["config", "commit.gpgsign", "false"]).unwrap();
        directory
    }

    #[test]
    fn branch_snapshots_include_tip_commit_dates_for_local_and_remote_branches() {
        let directory = repo();
        let root = directory.path();
        assert!(snapshot(root).unwrap().branches[0]
            .last_commit_date
            .is_none());
        for (date, message) in [
            ("2025-01-15T10:00:00+08:00", "old"),
            ("2026-10-20T10:00:00+08:00", "recent"),
        ] {
            let mut process = command(Some(root));
            process
                .args(["commit", "--allow-empty", "-m", message])
                .env("GIT_AUTHOR_DATE", date)
                .env("GIT_COMMITTER_DATE", date);
            let result =
                crate::process::output_with_timeout(&mut process, Duration::from_secs(30)).unwrap();
            assert!(result.status.success(), "{}", error_text(&result));
            if message == "old" {
                run(root, &["branch", "legacy"]).unwrap();
                run(root, &["update-ref", "refs/remotes/origin/legacy", "HEAD"]).unwrap();
            }
        }
        run(root, &["update-ref", "refs/remotes/origin/main", "HEAD"]).unwrap();
        let state = snapshot(root).unwrap();
        for name in ["legacy", "origin/legacy"] {
            let branch = state
                .branches
                .iter()
                .find(|branch| branch.name == name)
                .unwrap();
            assert!(branch
                .last_commit_date
                .as_deref()
                .unwrap()
                .starts_with("2025-01-15T10:00:00+08:00"));
            assert_eq!(branch.remote, name.starts_with("origin/"));
        }
        assert_eq!(
            state.branches[0].last_commit_date.as_deref(),
            Some("2026-10-20T10:00:00+08:00")
        );
        assert!(
            state
                .branches
                .iter()
                .find(|branch| branch.name == "main")
                .unwrap()
                .current
        );
    }

    #[test]
    fn repository_change_count_tracks_distinct_paths_in_both_areas() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        assert_eq!(repository_change_count(path).unwrap(), 0);
        fs::write(root.join("both.txt"), "first\n").unwrap();
        fs::write(root.join("staged.txt"), "staged\n").unwrap();
        run(root, &["add", "both.txt", "staged.txt"]).unwrap();
        fs::write(root.join("both.txt"), "edited again\n").unwrap();
        fs::write(root.join("new.txt"), "new\n").unwrap();
        assert_eq!(repository_change_count(path).unwrap(), 3);
        run(root, &["commit", "-m", "initial"]).unwrap();
        assert_eq!(repository_change_count(path).unwrap(), 2);
        run(root, &["rm", "--cached", "staged.txt"]).unwrap();
        assert_eq!(repository_change_count(path).unwrap(), 3);
        let child = root.join("child");
        fs::create_dir(&child).unwrap();
        assert!(repository_change_count(child.to_str().unwrap()).is_err());
    }

    #[test]
    fn unicode_paths_and_unborn_stage_unstage_commit() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        let filename = "中文 file.txt";
        fs::write(directory.path().join(filename), "first line\n").unwrap();
        let initial = open_repository(path).unwrap();
        assert!(initial.head.is_none());
        assert_eq!(initial.branch, "main");
        assert_eq!(initial.files[0].path, filename);
        assert!(initial.files[0].untracked);
        assert!(read_diff(path, filename, false)
            .unwrap()
            .contains("+first line"));
        let staged = stage_files(path, &[filename.to_owned()]).unwrap();
        assert!(staged.files[0].staged);
        assert!(read_diff(path, filename, true)
            .unwrap()
            .contains("+first line"));
        let unstaged = unstage_files(path, &[filename.to_owned()]).unwrap();
        assert!(unstaged.files[0].untracked);
        assert!(directory.path().join(filename).exists());
        stage_files(path, &[filename.to_owned()]).unwrap();
        let committed = create_commit(path, "first commit").unwrap();
        assert!(committed.head.is_some());
        assert!(committed.files.is_empty());
        assert_eq!(committed.commits[0].subject, "first commit");
        fs::write(directory.path().join(filename), "second line\n").unwrap();
        assert!(read_diff(path, filename, false)
            .unwrap()
            .contains("+second line"));
        stage_files(path, &[filename.to_owned()]).unwrap();
        let restored = unstage_files(path, &[filename.to_owned()]).unwrap();
        assert!(!restored.files[0].staged);
        assert!(restored.files[0].unstaged);
        assert_eq!(
            fs::read_to_string(directory.path().join(filename)).unwrap(),
            "second line\n"
        );
    }

    #[test]
    fn stage_single_file_uses_literal_path() {
        let directory = repo();
        let root = directory.path();
        let selected = "-中文 [1].txt";
        let unselected = "-中文 1.txt";
        for filename in [selected, unselected] {
            fs::write(root.join(filename), "contents\n").unwrap();
        }

        let staged = stage_files(root.to_str().unwrap(), &[selected.to_owned()]).unwrap();
        assert_eq!(
            run(root, &["ls-files", "-z"]).unwrap(),
            format!("{selected}\0").into_bytes()
        );
        assert!(staged
            .files
            .iter()
            .any(|file| file.path == selected && file.staged));
        assert!(staged
            .files
            .iter()
            .any(|file| file.path == unselected && file.untracked));
    }

    #[test]
    fn stage_and_unstage_batch_exceeding_windows_command_line_limit() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        let suffix = "a".repeat(90);
        let files: Vec<String> = (0..360)
            .map(|index| format!("file-{index:03}-{suffix}.txt"))
            .collect();
        assert!(files.iter().map(|path| path.len() + 1).sum::<usize>() > 32_767);
        for filename in &files {
            fs::write(root.join(filename), "contents\n").unwrap();
        }

        let staged = stage_files(path, &files).unwrap();
        assert_eq!(staged.files.len(), files.len());
        assert!(staged.files.iter().all(|file| file.staged));
        let index = run(root, &["ls-files", "-z"]).unwrap();
        assert_eq!(
            index.strip_suffix(&[0]).unwrap(),
            files.join("\0").as_bytes()
        );

        let unborn = unstage_files(path, &files).unwrap();
        assert_eq!(unborn.files.len(), files.len());
        assert!(unborn.files.iter().all(|file| file.untracked));

        fs::write(root.join("keep.txt"), "initial\n").unwrap();
        run(root, &["add", "keep.txt"]).unwrap();
        run(root, &["commit", "-m", "initial"]).unwrap();
        fs::write(root.join("keep.txt"), "staged\n").unwrap();
        run(root, &["add", "--all"]).unwrap();
        fs::write(root.join(&files[0]), "edited after staging\n").unwrap();

        let after = unstage_files(path, &files).unwrap();
        assert_eq!(
            after.files.iter().filter(|f| f.untracked).count(),
            files.len()
        );
        assert_eq!(
            run_text(root, &["diff", "--cached", "--name-only"]).unwrap(),
            "keep.txt"
        );
        assert_eq!(
            fs::read_to_string(root.join(&files[0])).unwrap(),
            "edited after staging\n"
        );
    }

    #[test]
    fn staged_diff_excludes_unstaged_worktree_changes() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        let filename = "tracked.txt";
        fs::write(directory.path().join(filename), "base\n").unwrap();
        stage_files(path, &[filename.to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();

        fs::write(directory.path().join(filename), "staged content\n").unwrap();
        stage_files(path, &[filename.to_owned()]).unwrap();
        fs::write(directory.path().join(filename), "unstaged content\n").unwrap();
        fs::write(directory.path().join("unstaged.txt"), "untracked content\n").unwrap();

        let diff = read_staged_diff(path).unwrap();

        assert!(diff.contains("+staged content"));
        assert!(!diff.contains("unstaged content"));
        assert!(!diff.contains("unstaged.txt"));
    }

    #[test]
    fn large_diffs_are_bounded_but_ai_diff_keeps_a_prefix() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        let filename = "large.txt";
        // Multiple lines ensure Git treats this as text and produces a large diff.
        fs::write(root.join(filename), "😀 text\n".repeat(300_000)).unwrap();

        let error = read_diff(path, filename, false).unwrap_err();
        assert!(error.contains("输出超过"), "{error}");

        run(root, &["add", "--", filename]).unwrap();
        let error = read_diff(path, filename, true).unwrap_err();
        assert!(error.contains("输出超过"), "{error}");

        let ai_diff = read_staged_diff(path).unwrap();
        assert!(ai_diff.contains("+😀 text"));
        assert!(ai_diff.ends_with("[差异内容过长，后续部分已省略]"));
        assert!(ai_diff.chars().count() < 30_100);
    }

    #[test]
    fn renamed_paths_do_not_create_phantom_files() {
        let files = parse_status(b"R  new name.txt\0old name.txt\0?? other.txt\0").unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].path, "new name.txt");
        assert_eq!(files[0].old_path.as_deref(), Some("old name.txt"));
        assert!(files[0].staged);
        assert!(files[1].untracked);
    }

    #[test]
    fn conflicted_files_remain_visible_in_working_changes() {
        let files = parse_status(b"UU conflict.txt\0AA added.txt\0DD deleted.txt\0").unwrap();
        assert!(files
            .iter()
            .all(|file| file.conflicted && file.unstaged && !file.staged));
    }

    #[test]
    fn rejects_outside_paths_and_empty_commits() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        assert!(stage_files(path, &["../outside.txt".to_owned()]).is_err());
        assert!(stage_files(path, &["file.txt\0other.txt".to_owned()]).is_err());
        assert!(create_commit(path, " ").is_err());
        assert!(fetch_repository(path).unwrap_err().contains("远程"));
        assert!(push_repository(path).unwrap_err().contains("远程"));
    }

    #[test]
    fn fetch_updates_remote_history_and_branches_without_changing_local_work() {
        let remote = tempfile::tempdir().unwrap();
        run(remote.path(), &["init", "--bare", "-b", "main"]).unwrap();
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        run(
            root,
            &["remote", "add", "origin", remote.path().to_str().unwrap()],
        )
        .unwrap();
        fs::write(root.join("README.md"), "base\n").unwrap();
        stage_files(path, &["README.md".to_owned()]).unwrap();
        let base = create_commit(path, "shared base").unwrap().head.unwrap();
        push_repository(path).unwrap();

        let contributor = repo();
        let contributor_root = contributor.path();
        run(
            contributor_root,
            &["remote", "add", "origin", remote.path().to_str().unwrap()],
        )
        .unwrap();
        fetch_repository(contributor_root.to_str().unwrap()).unwrap();
        run(contributor_root, &["reset", "--hard", "origin/main"]).unwrap();
        run(
            contributor_root,
            &["commit", "--allow-empty", "-m", "remote update"],
        )
        .unwrap();
        let remote_tip = run_text(contributor_root, &["rev-parse", "HEAD"]).unwrap();
        run(
            contributor_root,
            &["push", "origin", "HEAD:main", "HEAD:feature/new"],
        )
        .unwrap();

        fs::write(root.join("README.md"), "staged work\n").unwrap();
        stage_files(path, &["README.md".to_owned()]).unwrap();
        fs::write(root.join("README.md"), "working changes\n").unwrap();
        let index_before = run_text(root, &["rev-parse", ":README.md"]).unwrap();
        let before = open_repository(path).unwrap();
        assert_eq!(before.behind, 0);
        assert!(!before
            .commits
            .iter()
            .any(|commit| commit.hash == remote_tip));

        let after = fetch_repository(path).unwrap();
        assert_eq!(after.head.as_deref(), Some(base.as_str()));
        assert_eq!((after.ahead, after.behind), (0, 1));
        assert_eq!(after.upstream.unwrap().hash, remote_tip);
        assert!(after
            .branches
            .iter()
            .any(|branch| branch.name == "origin/feature/new" && branch.remote));
        let incoming = after
            .commits
            .iter()
            .find(|commit| commit.hash == remote_tip)
            .unwrap();
        assert_eq!(incoming.subject, "remote update");
        assert!(incoming.remote && !incoming.local);
        assert_eq!(
            run_text(root, &["rev-parse", ":README.md"]).unwrap(),
            index_before
        );
        assert_eq!(
            fs::read_to_string(root.join("README.md")).unwrap(),
            "working changes\n"
        );
        assert!(after.files[0].staged && after.files[0].unstaged);
    }

    #[test]
    fn push_sets_upstream_then_sends_later_commits() {
        let remote = tempfile::tempdir().unwrap();
        run(remote.path(), &["init", "--bare", "-b", "main"]).unwrap();
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        let remote_path = remote.path().to_str().unwrap();
        run(directory.path(), &["remote", "add", "origin", remote_path]).unwrap();
        fs::write(directory.path().join("README.md"), "first\n").unwrap();
        stage_files(path, &["README.md".to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();

        let first_push = push_repository(path).unwrap();
        assert!(first_push.has_upstream);
        assert_eq!(first_push.ahead, 0);
        assert_eq!(
            run_text(remote.path(), &["rev-parse", "refs/heads/main"]).unwrap(),
            first_push.head.unwrap()
        );

        fs::write(directory.path().join("README.md"), "second\n").unwrap();
        stage_files(path, &["README.md".to_owned()]).unwrap();
        create_commit(path, "second commit").unwrap();
        assert_eq!(open_repository(path).unwrap().ahead, 1);

        let second_push = push_repository(path).unwrap();
        assert_eq!(second_push.ahead, 0);
        assert_eq!(
            run_text(remote.path(), &["rev-parse", "refs/heads/main"]).unwrap(),
            second_push.head.unwrap()
        );
    }

    #[test]
    fn unstaging_modified_unborn_file_keeps_working_contents() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        let filename = "draft.txt";
        fs::write(directory.path().join(filename), "staged\n").unwrap();
        stage_files(path, &[filename.to_owned()]).unwrap();
        fs::write(directory.path().join(filename), "new working content\n").unwrap();
        let result = unstage_files(path, &[filename.to_owned()]).unwrap();
        assert!(result.files[0].untracked);
        assert_eq!(
            fs::read_to_string(directory.path().join(filename)).unwrap(),
            "new working content\n"
        );
    }

    #[test]
    fn discarding_worktree_changes_keeps_staged_contents() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        let filename = "tracked.txt";
        fs::write(directory.path().join(filename), "base\n").unwrap();
        stage_files(path, &[filename.to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();
        fs::write(directory.path().join(filename), "staged contents\n").unwrap();
        stage_files(path, &[filename.to_owned()]).unwrap();
        fs::write(directory.path().join(filename), "unstaged contents\n").unwrap();

        let restored = discard_changes(path, &[filename.to_owned()]).unwrap();

        assert_eq!(
            fs::read_to_string(directory.path().join(filename)).unwrap(),
            "staged contents\n"
        );
        assert_eq!(restored.files.len(), 1);
        assert!(restored.files[0].staged);
        assert!(!restored.files[0].unstaged);
        assert!(read_diff(path, filename, true)
            .unwrap()
            .contains("+staged contents"));
        assert!(read_diff(path, filename, false).unwrap().is_empty());
    }

    #[test]
    fn discarding_untracked_file_removes_only_that_file() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        fs::write(directory.path().join("remove.txt"), "remove me\n").unwrap();
        fs::write(directory.path().join("keep.txt"), "keep me\n").unwrap();

        let restored = discard_changes(path, &["remove.txt".to_owned()]).unwrap();

        assert!(!directory.path().join("remove.txt").exists());
        assert!(directory.path().join("keep.txt").exists());
        assert_eq!(restored.files.len(), 1);
        assert_eq!(restored.files[0].path, "keep.txt");
    }

    #[test]
    fn bulk_discard_rejects_conflicts_before_restoring_any_file() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        fs::write(directory.path().join("conflict.txt"), "base\n").unwrap();
        fs::write(directory.path().join("other.txt"), "base\n").unwrap();
        stage_files(path, &["conflict.txt".to_owned(), "other.txt".to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();
        run(directory.path(), &["branch", "feature"]).unwrap();
        fs::write(directory.path().join("conflict.txt"), "main change\n").unwrap();
        stage_files(path, &["conflict.txt".to_owned()]).unwrap();
        create_commit(path, "main change").unwrap();
        run(directory.path(), &["switch", "feature"]).unwrap();
        fs::write(directory.path().join("conflict.txt"), "feature change\n").unwrap();
        stage_files(path, &["conflict.txt".to_owned()]).unwrap();
        create_commit(path, "feature change").unwrap();
        run(directory.path(), &["switch", "main"]).unwrap();
        assert!(run(directory.path(), &["merge", "feature"]).is_err());
        fs::write(directory.path().join("other.txt"), "keep this change\n").unwrap();

        let result = discard_changes(path, &["other.txt".to_owned(), "conflict.txt".to_owned()]);

        assert!(result.unwrap_err().contains("合并冲突"));
        assert_eq!(
            fs::read_to_string(directory.path().join("other.txt")).unwrap(),
            "keep this change\n"
        );
    }

    #[test]
    fn unstaging_rename_restores_both_index_paths() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        fs::write(directory.path().join("old.txt"), "hello\n").unwrap();
        stage_files(path, &["old.txt".to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();
        run(directory.path(), &["mv", "old.txt", "new.txt"]).unwrap();
        let before = open_repository(path).unwrap();
        assert_eq!(before.files[0].index_status, "R");
        let after = unstage_files(path, &["new.txt".to_owned()]).unwrap();
        assert!(after.files.iter().all(|file| !file.staged));
        assert!(directory.path().join("new.txt").exists());
        assert!(!directory.path().join("old.txt").exists());
    }

    #[test]
    fn worktree_snapshot_and_branch_switch() {
        let directory = repo();
        let path = directory.path().to_str().unwrap();
        fs::write(directory.path().join("README.md"), "hello\n").unwrap();
        stage_files(path, &["README.md".to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();
        run(directory.path(), &["branch", "feature"]).unwrap();
        assert_eq!(
            checkout_branch(path, "feature", false).unwrap().branch,
            "feature"
        );
        let worktree = tempfile::tempdir().unwrap();
        let worktree_path = worktree.path().join("linked");
        run(
            directory.path(),
            &["worktree", "add", worktree_path.to_str().unwrap(), "main"],
        )
        .unwrap();
        let snapshot = open_repository(worktree_path.to_str().unwrap()).unwrap();
        assert_eq!(snapshot.branch, "main");
        assert_eq!(snapshot.commits[0].subject, "initial");
    }

    fn count_git_commands<T>(action: impl FnOnce() -> T) -> (T, usize) {
        let before = GIT_COMMAND_COUNT.with(|count| count.get());
        let result = action();
        let after = GIT_COMMAND_COUNT.with(|count| count.get());
        (result, after.saturating_sub(before))
    }

    #[test]
    fn repository_root_cache_handles_hits_subdirs_and_deleted_git_dir() {
        let directory = repo();
        let root = directory.path().canonicalize().unwrap();
        let path = directory.path().to_str().unwrap();
        let sub = directory.path().join("nested-dir");
        fs::create_dir(&sub).unwrap();

        let (first, first_calls) = count_git_commands(|| repository_root(path));
        assert_eq!(first.unwrap(), root);
        assert_eq!(first_calls, 1);

        let (second, second_calls) = count_git_commands(|| repository_root(path));
        assert_eq!(second.unwrap(), root);
        assert_eq!(second_calls, 0);

        assert_eq!(repository_root(sub.to_str().unwrap()).unwrap(), root);

        fs::remove_dir_all(directory.path().join(".git")).unwrap();
        assert!(repository_root(path).is_err());
    }

    #[test]
    fn file_status_avoids_full_scan_for_untracked_and_recovers_renames() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        fs::write(root.join("untracked.txt"), "new file\n").unwrap();
        let (entry, untracked_calls) =
            count_git_commands(|| file_status(root, "untracked.txt", true));
        let entry = entry.unwrap().expect("untracked entry");
        assert!(entry.untracked);
        assert_eq!(untracked_calls, 1);

        fs::write(root.join("old.txt"), "line 1\nline 2\nline 3\nline 4\n").unwrap();
        stage_files(path, &["old.txt".into()]).unwrap();
        create_commit(path, "initial").unwrap();
        run(root, &["mv", "old.txt", "new.txt"]).unwrap();

        let renamed = file_status(root, "new.txt", true)
            .unwrap()
            .expect("renamed entry");
        assert_eq!(renamed.index_status, "R");
        assert_eq!(renamed.old_path.as_deref(), Some("old.txt"));
        assert!(read_diff(path, "new.txt", true)
            .unwrap()
            .contains("rename from old.txt"));
    }

    #[test]
    fn parses_remote_transfer_progress_with_speed_and_percent() {
        assert_eq!(
            parse_remote_progress("Writing objects:  50% (83/164), 27.49 MiB | 186.00 KiB/s"),
            Some(RemoteProgress {
                phase: "正在上传对象".into(),
                percent: Some(50),
                detail: Some("27.49 MiB | 186.00 KiB/s".into()),
            })
        );
        assert_eq!(
            parse_remote_progress("Compressing objects: 100% (150/150), done."),
            Some(RemoteProgress {
                phase: "正在压缩对象".into(),
                percent: Some(100),
                detail: None,
            })
        );
        assert_eq!(
            parse_remote_progress("remote: Resolving deltas:  52% (11/21)"),
            Some(RemoteProgress {
                phase: "正在处理差异".into(),
                percent: Some(52),
                detail: None,
            })
        );
        assert_eq!(parse_remote_progress("Everything up-to-date"), None);
    }

    #[test]
    fn managed_push_emits_progress_and_respects_custom_ssh_config() {
        let remote = tempfile::tempdir().unwrap();
        run(remote.path(), &["init", "--bare", "-b", "main"]).unwrap();
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        run(
            root,
            &["remote", "add", "origin", remote.path().to_str().unwrap()],
        )
        .unwrap();
        fs::write(root.join("README.md"), "hello\n").unwrap();
        stage_files(path, &["README.md".to_owned()]).unwrap();
        create_commit(path, "initial").unwrap();

        let state = PushState::default();
        let mut updates = Vec::new();
        let pushed = push_repository_managed(&state, path, |update| updates.push(update)).unwrap();
        assert!(pushed.has_upstream);
        assert_eq!(pushed.ahead, 0);
        assert_eq!(
            updates.first().map(|item| item.phase.as_str()),
            Some("正在连接远程仓库")
        );

        run(root, &["config", "core.sshCommand", "custom-ssh -p 2222"]).unwrap();
        assert!(custom_ssh_configured(Some(root)));
    }
}
