use super::RepositorySnapshot;
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastedProjectEntries {
    pub count: usize,
    pub paste_error: Option<String>,
    pub snapshot: Option<RepositorySnapshot>,
    pub refresh_error: Option<String>,
}

#[cfg(windows)]
pub use self::windows::paste_project_entries;

#[cfg(not(windows))]
pub fn paste_project_entries(
    _path: &str,
    _directory: &str,
) -> Result<PastedProjectEntries, String> {
    Err("系统文件粘贴目前仅支持 Windows。".into())
}

#[cfg(windows)]
mod windows {
    use super::{
        super::{
            file_actions::{powershell_script, run_powershell},
            files::{reparse, safe_path, validate_entry_name},
            snapshot, with_repository,
        },
        PastedProjectEntries,
    };
    use std::{
        collections::HashSet,
        fs::{self, File},
        io,
        os::windows::ffi::OsStrExt,
        path::{Component, Path, PathBuf, Prefix},
        time::Duration,
    };
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;

    const MAX_ENTRIES: usize = 100_000;

    fn clipboard_files() -> Result<Vec<PathBuf>, String> {
        let script = powershell_script(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $list = [System.Windows.Forms.Clipboard]::GetFileDropList(); \
             [string[]]$files = @(); \
             if ($null -ne $list) { $files = @($list) }; \
             ConvertTo-Json -InputObject $files -Compress",
        );
        let bytes = run_powershell(&script, Duration::from_secs(15), 1024 * 1024)?;
        serde_json::from_slice::<Vec<PathBuf>>(&bytes)
            .map_err(|_| "无法读取剪贴板中的文件路径。".into())
    }

    fn paste_directory(root: &Path, directory: &str) -> Result<PathBuf, String> {
        let target = safe_path(root, directory, true)?;
        if !target.is_dir() {
            return Err("请选择要粘贴到的目录。".into());
        }
        Ok(target)
    }

    fn paste_name(name: &std::ffi::OsStr) -> Result<&str, String> {
        let name = name.to_str().ok_or("暂不支持非 UTF-8 文件名。")?;
        validate_entry_name(name)?;
        Ok(name)
    }

    fn validate_source_path(path: &Path) -> Result<(), String> {
        if !path.is_absolute() {
            return Err("剪贴板中的文件路径无效。".into());
        }
        for component in path.components() {
            match component {
                Component::Normal(name) => {
                    paste_name(name)?;
                }
                Component::Prefix(prefix)
                    if matches!(
                        prefix.kind(),
                        Prefix::Disk(_)
                            | Prefix::UNC(..)
                            | Prefix::VerbatimDisk(_)
                            | Prefix::VerbatimUNC(..)
                    ) => {}
                Component::RootDir => {}
                _ => return Err("剪贴板中的文件路径无效。".into()),
            }
        }
        Ok(())
    }

    fn source_metadata(path: &Path) -> Result<fs::Metadata, String> {
        let metadata = fs::symlink_metadata(path)
            .map_err(|error| format!("无法读取剪贴板中的文件：{error}"))?;
        if reparse(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
            return Err("只能粘贴普通文件和目录。".into());
        }
        Ok(metadata)
    }

    fn copy_to_staging(
        source: &Path,
        target: PathBuf,
        remaining: &mut usize,
    ) -> Result<(), String> {
        let mut pending = vec![(source.to_owned(), target)];
        while let Some((source, target)) = pending.pop() {
            *remaining = remaining
                .checked_sub(1)
                .ok_or("文件数量过多，请使用资源管理器粘贴。")?;
            let metadata = source_metadata(&source)?;
            if metadata.is_dir() {
                fs::create_dir(&target).map_err(|error| error.to_string())?;
                for entry in fs::read_dir(source).map_err(|error| error.to_string())? {
                    if pending.len() >= *remaining {
                        return Err("文件数量过多，请使用资源管理器粘贴。".into());
                    }
                    let entry = entry.map_err(|error| error.to_string())?;
                    let name = entry.file_name();
                    pending.push((entry.path(), target.join(paste_name(&name)?)));
                }
            } else {
                let mut input = File::open(source).map_err(|error| error.to_string())?;
                let mut output = File::create_new(target).map_err(|error| error.to_string())?;
                io::copy(&mut input, &mut output).map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    }

    fn publish_entry(source: &Path, target: &Path) -> io::Result<()> {
        let source: Vec<_> = source.as_os_str().encode_wide().chain([0]).collect();
        let target: Vec<_> = target.as_os_str().encode_wide().chain([0]).collect();
        // Both paths are on the destination volume. MoveFileW rejects an existing target.
        if unsafe { MoveFileW(source.as_ptr(), target.as_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn paste_sources(
        root: &Path,
        directory: &str,
        sources: &[PathBuf],
    ) -> Result<(usize, Option<String>), String> {
        if sources.is_empty() {
            return Err("剪贴板中没有可粘贴的文件或目录。".into());
        }
        let destination = paste_directory(root, directory)?;
        let destination_key = PathBuf::from(destination.to_string_lossy().to_lowercase());
        let mut names = HashSet::new();
        let mut entries = Vec::with_capacity(sources.len());
        for source in sources {
            validate_source_path(source)?;
            for ancestor in source
                .ancestors()
                .take_while(|ancestor| ancestor.file_name().is_some())
            {
                source_metadata(ancestor)?;
            }
            let source = source.canonicalize().map_err(|error| error.to_string())?;
            validate_source_path(&source)?;
            let name = paste_name(source.file_name().ok_or("无法粘贴整个磁盘或共享根目录。")?)?;
            let source_key = PathBuf::from(source.to_string_lossy().to_lowercase());
            if destination_key.starts_with(source_key) {
                return Err("不能将目录粘贴到它本身或它的子目录中。".into());
            }
            let occupied = match fs::symlink_metadata(destination.join(name)) {
                Ok(_) => true,
                Err(error) if error.kind() == io::ErrorKind::NotFound => false,
                Err(error) => return Err(error.to_string()),
            };
            if occupied || !names.insert(name.to_lowercase()) {
                return Err(format!("存在同名项目「{name}」，请更名后重试。"));
            }
            let name = name.to_owned();
            entries.push((source, name));
        }

        let staging = tempfile::Builder::new()
            .prefix(".easygit-paste-")
            .tempdir_in(&destination)
            .map_err(|error| error.to_string())?;
        let mut remaining = MAX_ENTRIES;
        for (index, (source, name)) in entries.iter().enumerate() {
            copy_to_staging(
                source,
                staging.path().join(index.to_string()),
                &mut remaining,
            )
            .map_err(|error| format!("无法复制「{name}」：{error}"))?;
        }
        for (index, (_, name)) in entries.iter().enumerate() {
            let result = paste_directory(root, directory).and_then(|target| {
                publish_entry(&staging.path().join(index.to_string()), &target.join(name))
                    .map_err(|error| error.to_string())
            });
            if let Err(error) = result {
                let error = format!("无法粘贴「{name}」：{error}");
                if index == 0 {
                    return Err(error);
                }
                return Ok((index, Some(error)));
            }
        }
        Ok((entries.len(), None))
    }

    pub fn paste_project_entries(
        path: &str,
        directory: &str,
    ) -> Result<PastedProjectEntries, String> {
        let sources = clipboard_files()?;
        with_repository(path, |root| {
            let (count, paste_error) = paste_sources(root, directory, &sources)?;
            let (snapshot, refresh_error) = match snapshot(root) {
                Ok(snapshot) => (Some(snapshot), None),
                Err(error) => (None, Some(error)),
            };
            Ok(PastedProjectEntries {
                count,
                paste_error,
                snapshot,
                refresh_error,
            })
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn pastes_file_and_directory_without_changing_sources() {
            let repo = super::super::super::tests::repo();
            let root = repo.path().canonicalize().unwrap();
            let sources = tempfile::tempdir().unwrap();
            let file = sources.path().join("中文 O'Brien [1].txt");
            let folder = sources.path().join("素材");
            fs::write(&file, "clipboard content").unwrap();
            fs::create_dir_all(folder.join("inner")).unwrap();
            fs::write(folder.join("inner/图.png"), [0, 255, 7]).unwrap();
            fs::create_dir(root.join("docs")).unwrap();

            assert_eq!(
                paste_sources(&root, "", std::slice::from_ref(&file)).unwrap(),
                (1, None)
            );
            assert_eq!(
                paste_sources(&root, "docs", std::slice::from_ref(&folder)).unwrap(),
                (1, None)
            );
            assert_eq!(
                fs::read_to_string(root.join(file.file_name().unwrap())).unwrap(),
                "clipboard content"
            );
            assert_eq!(
                fs::read(root.join("docs/素材/inner/图.png")).unwrap(),
                [0, 255, 7]
            );
            assert!(file.is_file() && folder.is_dir());
        }

        #[test]
        fn rejects_collisions_git_metadata_and_self_pastes_before_publishing() {
            let repo = super::super::super::tests::repo();
            let root = repo.path().canonicalize().unwrap();
            let external = tempfile::tempdir().unwrap();
            let unrelated = external.path().join("new.txt");
            let duplicate = external.path().join("FILE.txt");
            let nested = external.path().join("nested");
            fs::write(&unrelated, "untouched").unwrap();
            fs::write(&duplicate, "from clipboard").unwrap();
            fs::write(root.join("file.txt"), "original").unwrap();
            fs::create_dir(&nested).unwrap();
            fs::write(nested.join(".git"), "gitdir: elsewhere").unwrap();
            fs::create_dir_all(root.join("inside/child")).unwrap();

            assert!(paste_sources(&root, "", &[unrelated.clone(), duplicate]).is_err());
            assert!(paste_sources(&root, "", &[unrelated.clone(), nested]).is_err());
            assert!(paste_sources(&root, "inside/child", &[root.join("inside")]).is_err());
            assert!(paste_sources(&root, ".git", &[unrelated]).is_err());
            assert!(paste_sources(&root, "", &[]).is_err());
            assert!(!root.join("new.txt").exists());
            assert!(!root.join("nested").exists());
            assert_eq!(
                fs::read_to_string(root.join("file.txt")).unwrap(),
                "original"
            );
            assert!(!fs::read_dir(&root).unwrap().flatten().any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with(".easygit-paste-")));
        }

        #[test]
        fn publishing_a_staged_entry_cannot_overwrite_a_new_collision() {
            let folder = tempfile::tempdir().unwrap();
            let source = folder.path().join("staged");
            let target = folder.path().join("target");
            fs::write(&source, "copied").unwrap();
            fs::write(&target, "existing").unwrap();
            assert!(publish_entry(&source, &target).is_err());
            assert_eq!(fs::read_to_string(&target).unwrap(), "existing");
            assert!(source.exists());
        }
    }
}
