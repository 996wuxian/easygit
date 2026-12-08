use semver::Version;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

const RELEASES_URL: &str = "https://github.com/996wuxian/easygit/releases";
const RELEASE_PAGE_PREFIX: &str = "https://github.com/996wuxian/easygit/releases/tag/";
const DOWNLOAD_PROGRESS_EVENT: &str = "easygit-update-download-progress";

#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<PendingUpdate>>,
    busy: AtomicBool,
}

struct PendingUpdate {
    update: Update,
    info: UpdateInfo,
    downloaded_bytes: Option<Vec<u8>>,
}

struct BusyGuard<'a>(&'a AtomicBool);

impl<'a> BusyGuard<'a> {
    fn acquire(flag: &'a AtomicBool) -> Result<Self, String> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self(flag))
            .map_err(|_| "更新包正在下载或安装，请稍候。".into())
    }
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current_version: String,
    latest_version: String,
    has_update: bool,
    release_url: String,
    published_at: Option<String>,
    notes: Option<String>,
    can_install: bool,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    downloaded_bytes: u64,
    total_bytes: u64,
}

fn release_url_for_version(version: &str) -> String {
    let trimmed = version.trim().trim_start_matches('v');
    let Ok(parsed) = Version::parse(trimmed) else {
        return RELEASES_URL.into();
    };
    let candidate = format!("{RELEASE_PAGE_PREFIX}v{parsed}");
    if validate_external_url(&candidate).is_ok() {
        candidate
    } else {
        RELEASES_URL.into()
    }
}

fn format_updater_error(error: UpdaterError) -> String {
    match error {
        UpdaterError::ReleaseNotFound => {
            "暂未找到支持自动更新的正式版本，请前往 GitHub 发布页查看。".into()
        }
        UpdaterError::TargetNotFound(_) | UpdaterError::TargetsNotFound(_) => {
            "此版本暂无适合当前系统的自动更新包，请前往 GitHub 下载。".into()
        }
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::SignedVersionMismatch { .. }
        | UpdaterError::MissingSignedVersion => {
            "更新包签名校验失败，已阻止安装，请重试或前往 GitHub 下载。".into()
        }
        UpdaterError::Reqwest(ref request_error) => {
            match request_error.status().map(|s| s.as_u16()) {
                Some(403 | 429) => "GitHub 暂时限制了更新检查，请稍后重试或前往发布页。".into(),
                Some(404) => "暂未找到支持自动更新的正式版本，请前往 GitHub 发布页查看。".into(),
                Some(_) => "GitHub 暂时无法提供版本信息，请稍后重试。".into(),
                None => "无法连接 GitHub，请检查网络或前往发布页下载。".into(),
            }
        }
        UpdaterError::Network(_) => "更新包下载失败，请重试或前往 GitHub 下载。".into(),
        UpdaterError::AuthenticationFailed => "安装需要系统授权，已取消更新。".into(),
        UpdaterError::PackageInstallFailed | UpdaterError::DebInstallFailed => {
            "自动安装未能完成，请重试或前往 GitHub 下载安装包。".into()
        }
        _ => "更新未能完成，请重试或前往 GitHub 发布页查看。".into(),
    }
}

fn update_info_from_release(current_version: String, update: &Update) -> UpdateInfo {
    let latest_version = update.version.trim().trim_start_matches('v').to_owned();
    let release_url = release_url_for_version(&latest_version);
    UpdateInfo {
        current_version,
        latest_version,
        has_update: true,
        release_url,
        published_at: update.date.map(|date| date.to_string()),
        notes: update
            .body
            .as_deref()
            .map(str::trim)
            .filter(|body| !body.is_empty())
            .map(str::to_owned),
        can_install: true,
    }
}

#[tauri::command]
pub async fn check_for_updates(app: tauri::AppHandle) -> Result<UpdateInfo, String> {
    let updater = app.updater().map_err(format_updater_error)?;
    let current_version = app.package_info().version.to_string();
    let checked = updater.check().await.map_err(format_updater_error)?;
    let state = app.state::<UpdateState>();
    let mut pending = state.pending.lock().map_err(|error| error.to_string())?;

    if let Some(update) = checked {
        let info = update_info_from_release(current_version, &update);
        let reused_bytes = pending.as_mut().and_then(|existing| {
            let same_artifact = existing.update.version == update.version
                && existing.update.download_url == update.download_url
                && existing.update.signature == update.signature;
            if same_artifact {
                existing.downloaded_bytes.take()
            } else {
                None
            }
        });
        *pending = Some(PendingUpdate {
            update,
            info: info.clone(),
            downloaded_bytes: reused_bytes,
        });
        Ok(info)
    } else {
        *pending = None;
        Ok(UpdateInfo {
            current_version: current_version.clone(),
            latest_version: current_version,
            has_update: false,
            release_url: RELEASES_URL.into(),
            published_at: None,
            notes: None,
            can_install: false,
        })
    }
}

#[tauri::command]
pub async fn download_update(
    app: tauri::AppHandle,
    window: tauri::Window,
) -> Result<UpdateInfo, String> {
    let state = app.state::<UpdateState>();
    let _guard = BusyGuard::acquire(&state.busy)?;

    let (update, info, already_downloaded) = {
        let guard = state.pending.lock().map_err(|error| error.to_string())?;
        let pending = guard.as_ref().ok_or("请先检查版本更新。")?;
        if !pending.info.has_update || !pending.info.can_install {
            return Err("当前版本无需更新。".into());
        }
        (
            pending.update.clone(),
            pending.info.clone(),
            pending.downloaded_bytes.is_some(),
        )
    };

    if already_downloaded {
        return Ok(info);
    }

    let downloaded = AtomicU64::new(0);
    let total = AtomicU64::new(0);
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let progress_window = window.clone();
    let finish_window = window;

    let bytes = update
        .download(
            |chunk_len, content_length| {
                let current =
                    downloaded.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                let known_total = if let Some(length) = content_length {
                    total.store(length, Ordering::Relaxed);
                    length
                } else {
                    total.load(Ordering::Relaxed)
                };
                if last_emit.elapsed() >= Duration::from_millis(200) {
                    let _ = progress_window.emit(
                        DOWNLOAD_PROGRESS_EVENT,
                        DownloadProgress {
                            downloaded_bytes: current,
                            total_bytes: known_total,
                        },
                    );
                    last_emit = Instant::now();
                }
            },
            || {
                let current = downloaded.load(Ordering::Relaxed);
                let known_total = total.load(Ordering::Relaxed);
                let final_total = if known_total > 0 {
                    known_total
                } else {
                    current
                };
                let _ = finish_window.emit(
                    DOWNLOAD_PROGRESS_EVENT,
                    DownloadProgress {
                        downloaded_bytes: current,
                        total_bytes: final_total,
                    },
                );
            },
        )
        .await
        .map_err(format_updater_error)?;

    let mut guard = state.pending.lock().map_err(|error| error.to_string())?;
    if let Some(pending) = guard.as_mut() {
        if pending.update.version == update.version
            && pending.update.download_url == update.download_url
            && pending.update.signature == update.signature
        {
            pending.downloaded_bytes = Some(bytes);
            return Ok(pending.info.clone());
        }
    }
    Err("版本信息已变更，请重新检查更新。".into())
}

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<UpdateState>();
    let _guard = BusyGuard::acquire(&state.busy)?;

    let (update, bytes) = {
        let mut guard = state.pending.lock().map_err(|error| error.to_string())?;
        let pending = guard.as_mut().ok_or("请先检查并下载更新。")?;
        let bytes = pending.downloaded_bytes.take().ok_or("请先下载更新包。")?;
        (pending.update.clone(), bytes)
    };

    let install_update = update.clone();
    let install_result =
        tauri::async_runtime::spawn_blocking(move || match install_update.install(&bytes) {
            Ok(()) => Ok(()),
            Err(error) => Err((bytes, format_updater_error(error))),
        })
        .await
        .map_err(|_| "自动安装未能启动，请重试或前往 GitHub 下载安装包。".to_string())?;

    if let Err((bytes, message)) = install_result {
        let mut guard = state.pending.lock().map_err(|error| error.to_string())?;
        if let Some(pending) = guard.as_mut() {
            if pending.update.version == update.version
                && pending.update.download_url == update.download_url
            {
                pending.downloaded_bytes = Some(bytes);
            }
        }
        return Err(message);
    }

    #[cfg(not(windows))]
    app.restart();

    Ok(())
}

fn validate_external_url(url: &str) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "链接地址无效。".to_string())?;
    let path = parsed.path();
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
        || !(matches!(
            path,
            "/996wuxian" | "/996wuxian/easygit" | "/996wuxian/easygit/releases"
        ) || path.starts_with(RELEASE_PAGE_PREFIX.trim_start_matches("https://github.com")))
    {
        return Err("仅支持打开 easygit 的 GitHub 作者、仓库和发布页面。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    validate_external_url(&url)?;
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("rundll32.exe");
        command
            .args(["url.dll,FileProtocolHandler", &url])
            .creation_flags(0x08000000);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg(&url);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(&url);
        command
    };
    command
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开浏览器，请复制链接后手动访问。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_safe_release_urls_and_falls_back_on_invalid_versions() {
        assert_eq!(
            release_url_for_version("0.2.8"),
            "https://github.com/996wuxian/easygit/releases/tag/v0.2.8"
        );
        assert_eq!(
            release_url_for_version("v0.2.8"),
            "https://github.com/996wuxian/easygit/releases/tag/v0.2.8"
        );
        assert_eq!(release_url_for_version(""), RELEASES_URL);
        assert_eq!(release_url_for_version("../../issues"), RELEASES_URL);
    }

    #[test]
    fn maps_updater_errors_to_clear_messages() {
        assert!(format_updater_error(UpdaterError::ReleaseNotFound).contains("自动更新"));
        assert!(
            format_updater_error(UpdaterError::TargetNotFound("windows-x86_64".into()))
                .contains("适合当前系统")
        );
        assert!(format_updater_error(UpdaterError::MissingSignedVersion).contains("签名校验失败"));
        assert!(format_updater_error(UpdaterError::Network("timeout".into())).contains("下载失败"));
        assert!(format_updater_error(UpdaterError::PackageInstallFailed).contains("自动安装"));
    }

    #[test]
    fn busy_guard_prevents_concurrent_operations_and_releases_on_drop() {
        let flag = AtomicBool::new(false);
        {
            let _guard = BusyGuard::acquire(&flag).unwrap();
            assert!(BusyGuard::acquire(&flag).is_err());
        }
        assert!(BusyGuard::acquire(&flag).is_ok());
    }

    #[test]
    fn external_links_are_limited_to_author_repository_and_releases() {
        for url in [
            "https://github.com/996wuxian",
            "https://github.com/996wuxian/easygit",
            "https://github.com/996wuxian/easygit/releases",
            "https://github.com/996wuxian/easygit/releases/tag/v0.2.0",
        ] {
            assert!(validate_external_url(url).is_ok());
        }
        for url in [
            "file:///C:/Windows",
            "http://github.com/996wuxian",
            "https://github.com.evil.test/996wuxian",
            "https://github.com/other/project",
            "https://github.com/996wuxian/easygit/releases/tag/../../issues",
            "https://user:secret@github.com/996wuxian",
            "https://github.com:444/996wuxian",
        ] {
            assert!(validate_external_url(url).is_err(), "{url}");
        }
    }
}
