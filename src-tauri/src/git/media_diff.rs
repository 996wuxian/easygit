use super::{
    comparison::{head_object, index_object, version_paths, GitVersionObject},
    files::{image_mime, safe_path},
    run, run_text, validate_files, with_repository,
};
use std::{fs, io, io::Read, path::Path};

const MAX_MEDIA_BYTES: usize = 64 * 1024 * 1024;
const TOO_LARGE: &str = "此版本超过 64 MiB，无法在差异面板中预览。";

fn supports_media(file: &str) -> bool {
    image_mime(file).is_some()
        || Path::new(file)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                matches!(
                    extension.to_ascii_lowercase().as_str(),
                    "mp4"
                        | "m4v"
                        | "mov"
                        | "webm"
                        | "ogv"
                        | "mp3"
                        | "m4a"
                        | "aac"
                        | "wav"
                        | "flac"
                        | "ogg"
                        | "oga"
                        | "opus"
                )
            })
}

fn object_media(root: &Path, object: GitVersionObject) -> Result<Vec<u8>, String> {
    if !matches!(object.mode.as_str(), "100644" | "100755") {
        return Err("此版本不是普通媒体文件。".into());
    }
    let size = run_text(root, &["cat-file", "-s", &object.oid])?
        .parse::<usize>()
        .map_err(|_| "无法识别 Git 文件大小。")?;
    if size > MAX_MEDIA_BYTES {
        return Err(TOO_LARGE.into());
    }
    run(root, &["cat-file", "blob", &object.oid])
}

fn working_media(root: &Path, file: &str) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(root.join(file)) {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取工作区文件：{error}")),
    }
    let path = safe_path(root, file, false)?;
    let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("此版本不是普通媒体文件。".into());
    }
    if metadata.len() > MAX_MEDIA_BYTES as u64 {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(MAX_MEDIA_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_MEDIA_BYTES {
        return Err(TOO_LARGE.into());
    }
    Ok(Some(bytes))
}

pub fn read_file_media(
    path: &str,
    file: &str,
    staged: bool,
    original: bool,
) -> Result<Vec<u8>, String> {
    validate_files(&[file.to_owned()])?;
    with_repository(path, |root| {
        let version_path = if original {
            version_paths(root, file, staged)?.0
        } else {
            file.to_owned()
        };
        if !supports_media(&version_path) {
            return Err("此版本的文件格式无法预览。".into());
        }
        let bytes = if !staged && !original {
            working_media(root, &version_path)?
        } else {
            let object = if staged && original {
                head_object(root, &version_path)?
            } else {
                index_object(root, &version_path)?
            };
            object
                .map(|object| object_media(root, object))
                .transpose()?
        };
        let Some(bytes) = bytes else {
            // The binary IPC body is empty only when this version does not exist.
            return Ok(Vec::new());
        };
        if bytes.is_empty() {
            return Err("此版本为空文件，无法预览。".into());
        }
        if bytes.starts_with(b"version https://git-lfs.github.com/spec/v1\n")
            || bytes.starts_with(b"version https://git-lfs.github.com/spec/v1\r\n")
        {
            return Err("此版本是 Git LFS 指针，无法直接预览。".into());
        }
        Ok(bytes)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{create_commit, stage_files, tests::repo};

    #[test]
    fn reads_head_index_and_worktree_media_independently() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        let filename = "中文 clip.MP4";
        let file = root.join(filename);
        fs::write(&file, [1, 0, 1]).unwrap();
        assert!(read_file_media(path, filename, false, true)
            .unwrap()
            .is_empty());
        stage_files(path, &[filename.into()]).unwrap();
        assert!(read_file_media(path, filename, true, true)
            .unwrap()
            .is_empty());
        create_commit(path, "base").unwrap();
        fs::write(&file, [2, 0, 2]).unwrap();
        stage_files(path, &[filename.into()]).unwrap();
        fs::write(&file, [3, 0, 3]).unwrap();
        assert_eq!(
            read_file_media(path, filename, true, true).unwrap(),
            [1, 0, 1]
        );
        assert_eq!(
            read_file_media(path, filename, true, false).unwrap(),
            [2, 0, 2]
        );
        assert_eq!(
            read_file_media(path, filename, false, true).unwrap(),
            [2, 0, 2]
        );
        assert_eq!(
            read_file_media(path, filename, false, false).unwrap(),
            [3, 0, 3]
        );
        fs::remove_file(file).unwrap();
        assert!(read_file_media(path, filename, false, false)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn uses_old_path_for_a_staged_image_rename() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        fs::write(root.join("before.svg"), svg).unwrap();
        stage_files(path, &["before.svg".into()]).unwrap();
        create_commit(path, "base").unwrap();
        run(root, &["mv", "before.svg", "after.svg"]).unwrap();
        assert_eq!(read_file_media(path, "after.svg", true, true).unwrap(), svg);
        assert_eq!(
            read_file_media(path, "after.svg", true, false).unwrap(),
            svg
        );
    }

    #[test]
    fn reports_unsupported_large_empty_and_lfs_versions() {
        let directory = repo();
        let root = directory.path();
        let path = root.to_str().unwrap();
        let file = fs::File::create(root.join("large.webm")).unwrap();
        file.set_len(MAX_MEDIA_BYTES as u64 + 1).unwrap();
        assert_eq!(
            read_file_media(path, "large.webm", false, false).unwrap_err(),
            TOO_LARGE
        );
        fs::write(root.join("empty.gif"), []).unwrap();
        assert!(read_file_media(path, "empty.gif", false, false)
            .unwrap_err()
            .contains("空文件"));
        fs::write(
            root.join("music.wav"),
            b"version https://git-lfs.github.com/spec/v1\n",
        )
        .unwrap();
        assert!(read_file_media(path, "music.wav", false, false)
            .unwrap_err()
            .contains("Git LFS"));
        assert!(read_file_media(path, "../outside.png", false, false).is_err());
        assert!(read_file_media(path, "source.html", false, false).is_err());
    }
}
