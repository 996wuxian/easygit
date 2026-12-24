use super::{
    comparison::{compare_contents, version_paths, working_content, FileComparison},
    optional_text, repository_root, run_mode, run_text, validate_files, OutputMode, DIFF_LIMIT,
};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    entries: Vec<Entry>,
    more: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    hash: String,
    author: String,
    date: String,
    subject: String,
    path: String,
    old_path: Option<String>,
    status: String,
    before: Option<String>,
    after: Option<String>,
    added: Option<usize>,
    removed: Option<usize>,
}

fn validate_path(file: &str) -> Result<(), String> {
    validate_files(&[file.to_owned()])?;
    for name in file.split(['/', '\\']) {
        super::files::validate_entry_name(name)?;
    }
    Ok(())
}

pub(super) fn object_id(value: &str) -> Result<Option<String>, String> {
    if !matches!(value.len(), 40 | 64) || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("文件版本标识无效。".into());
    }
    Ok((!value.bytes().all(|b| b == b'0')).then(|| value.to_owned()))
}

// --follow restricts each patch to one file. With -z, paths (including tabs
// and newlines) are separate fields for both the raw record and rename stats.
fn parse_log(data: &str, limit: usize) -> Result<Page, String> {
    let mut fields = data.split_terminator('\0').peekable();
    let mut entries = Vec::new();
    let invalid = "无法解析 Git 文件历史。";
    while let Some(hash) = fields.next() {
        let author = fields.next().ok_or(invalid)?;
        let date = fields.next().ok_or(invalid)?;
        let subject = fields.next().ok_or(invalid)?;
        if !fields
            .peek()
            .is_some_and(|s| s.trim_start().starts_with(':'))
        {
            // A merge may be listed without its own patch.
            continue;
        }
        if entries.len() == limit {
            return Ok(Page {
                entries,
                more: true,
            });
        }
        let header: Vec<_> = fields.next().ok_or(invalid)?.split_whitespace().collect();
        let [_, _, before, after, kind] = header.as_slice() else {
            return Err(invalid.into());
        };
        let status = kind.get(..1).ok_or(invalid)?;
        let renamed = matches!(status, "R" | "C");
        let old_path = if renamed {
            Some(fields.next().ok_or(invalid)?.to_owned())
        } else {
            None
        };
        let path = fields.next().ok_or(invalid)?;
        let mut stats = fields.next().ok_or(invalid)?.splitn(3, '\t');
        let added = stats.next().ok_or(invalid)?.parse().ok();
        let removed = stats.next().ok_or(invalid)?.parse().ok();
        if stats.next().ok_or(invalid)?.is_empty() {
            fields.next().ok_or(invalid)?;
            fields.next().ok_or(invalid)?;
        }
        entries.push(Entry {
            hash: hash.to_owned(),
            author: author.to_owned(),
            date: date.to_owned(),
            subject: subject.to_owned(),
            path: path.to_owned(),
            old_path,
            status: status.to_owned(),
            before: object_id(before)?,
            after: object_id(after)?,
            added,
            removed,
        });
    }
    Ok(Page {
        entries,
        more: false,
    })
}

pub fn history(path: &str, file: &str, limit: usize) -> Result<Page, String> {
    validate_path(file)?;
    let root = repository_root(path)?;
    let Some(head) = optional_text(&root, &["rev-parse", "--verify", "HEAD"])? else {
        return Ok(Page {
            entries: vec![],
            more: false,
        });
    };
    let (_, history_path) = version_paths(&root, file, false)?;
    let limit = limit.clamp(1, 5000);
    let bytes = run_mode(
        &root,
        &[
            "log",
            "--follow",
            "-M",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-show-signature",
            "--encoding=UTF-8",
            "--format=%H%x00%an%x00%aI%x00%s",
            "-z",
            "--raw",
            "--numstat",
            "--no-abbrev",
            &format!("-{}", limit + 1),
            &head,
            "--",
            &history_path,
        ],
        OutputMode::Bounded(DIFF_LIMIT),
    )?;
    parse_log(&String::from_utf8_lossy(&bytes), limit)
}

fn blob(root: &Path, oid: Option<&str>) -> Result<Option<Vec<u8>>, String> {
    let Some(oid) = oid else { return Ok(None) };
    if object_id(oid)?.is_none() || run_text(root, &["cat-file", "-t", oid])? != "blob" {
        return Err("此版本不支持文本预览。".into());
    }
    run_mode(
        root,
        &["cat-file", "blob", oid],
        OutputMode::Bounded(DIFF_LIMIT),
    )
    .map(Some)
}

pub fn compare(
    path: &str,
    base: Option<&str>,
    target: Option<&str>,
    working_file: Option<&str>,
) -> Result<FileComparison, String> {
    let root = repository_root(path)?;
    let original = blob(&root, base)?;
    let modified = if let Some(file) = working_file {
        validate_path(file)?;
        match std::fs::symlink_metadata(root.join(file)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            _ => {
                super::files::safe_path(&root, file, false)?;
                working_content(&root, file)?
            }
        }
    } else if base == target {
        return compare_contents(original.as_deref(), original.as_deref());
    } else {
        blob(&root, target)?
    };
    compare_contents(original.as_deref(), modified.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{run, tests::repo};
    use std::fs;

    #[test]
    fn follows_renames_and_compares_immutable_versions() {
        let dir = repo();
        let root = dir.path();
        let path = root.to_str().unwrap();
        fs::write(root.join("old name.txt"), "first\n").unwrap();
        run(root, &["add", "old name.txt"]).unwrap();
        run(root, &["commit", "-m", "create"]).unwrap();
        run(root, &["mv", "old name.txt", "新.txt"]).unwrap();
        assert_eq!(
            history(path, "新.txt", 10).unwrap().entries[0].path,
            "old name.txt"
        );
        run(root, &["commit", "-m", "rename"]).unwrap();
        fs::write(root.join("新.txt"), "second\n").unwrap();
        run(root, &["commit", "-am", "modify"]).unwrap();
        assert!(history(path, "新.txt", 2).unwrap().more);
        let page = history(path, "新.txt", 10).unwrap();
        assert_eq!(page.entries.len(), 3);
        let rows = &page.entries;
        assert_eq!(rows[1].old_path.as_deref(), Some("old name.txt"));
        assert_eq!((rows[0].added, rows[0].removed), (Some(1), Some(1)));
        assert!(rows[2].before.is_none());
        let first = rows[2].after.as_deref();
        assert!(compare(path, first, rows[0].after.as_deref(), None)
            .unwrap()
            .diff
            .contains("+second"));
        assert_eq!(
            compare(path, first, first, None)
                .unwrap()
                .unchanged
                .as_deref(),
            Some("first\n")
        );
        fs::write(root.join("新.txt"), "third\n").unwrap();
        assert!(compare(path, first, None, Some("新.txt"))
            .unwrap()
            .diff
            .contains("+third"));
        run(root, &["rm", "-f", "新.txt"]).unwrap();
        run(root, &["commit", "-m", "delete"]).unwrap();
        assert!(
            !compare(path, first, None, Some("新.txt"))
                .unwrap()
                .modified_exists
        );
        assert!(history(path, "新.txt", 1).unwrap().entries[0]
            .after
            .is_none());
    }

    #[test]
    fn empty_history_binary_and_invalid_requests() {
        let dir = repo();
        let root = dir.path();
        let path = root.to_str().unwrap();
        assert!(history(path, "missing", 25).unwrap().entries.is_empty());
        assert!(history(path, "../outside", 25).is_err());
        assert!(compare(path, None, None, Some(".git/config")).is_err());
        assert!(compare(path, None, Some("--help"), None).is_err());
        fs::write(root.join("raw"), b"a\0b").unwrap();
        run(root, &["add", "raw"]).unwrap();
        run(root, &["commit", "-m", "binary"]).unwrap();
        let page = history(path, "raw", 25).unwrap();
        assert_eq!(page.entries[0].added, None);
        assert!(
            compare(path, None, page.entries[0].after.as_deref(), None)
                .unwrap()
                .binary
        );
    }
}
