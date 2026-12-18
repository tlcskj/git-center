use super::{checked, git, text, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    hash::{DefaultHasher, Hash, Hasher},
    io::{ErrorKind, Write},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const TEXT_LIMIT: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Version {
    kind: &'static str,
    text: Option<String>,
}

impl Version {
    fn other(kind: &'static str) -> Self {
        Self { kind, text: None }
    }

    fn from_bytes(bytes: Vec<u8>) -> Self {
        if bytes.contains(&0) {
            return Self::other("binary");
        }
        match String::from_utf8(bytes) {
            Ok(text) => Self {
                kind: "text",
                text: Some(text),
            },
            Err(_) => Self::other("binary"),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    ours: Version,
    theirs: Version,
    working: Version,
    revision: String,
    can_resolve: bool,
    marker_size: usize,
}

#[derive(Deserialize)]
#[serde(tag = "choice", rename_all = "camelCase")]
pub enum Resolution {
    Ours,
    Theirs,
    Manual { text: String },
}

fn worktree_path(dir: &Path, file: &str) -> Result<PathBuf> {
    let relative = Path::new(file);
    if file.is_empty()
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("无效的冲突文件路径。".into());
    }
    let root = dir.canonicalize().map_err(|err| err.to_string())?;
    let path = root.join(relative);
    for parent in path.ancestors().skip(1) {
        match parent.canonicalize() {
            Ok(location) if location.starts_with(&root) => return Ok(path),
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            _ => break,
        }
    }
    Err("冲突文件的目录指向工作区之外。".into())
}

fn blob(dir: &Path, entry: Option<(&str, &str)>) -> Result<Version> {
    let Some((mode, hash)) = entry else {
        return Ok(Version::other("deleted"));
    };
    if mode == "160000" || mode == "120000" {
        return Ok(Version::other("special"));
    }
    let size: u64 = text(dir, &["cat-file", "-s", hash])?
        .trim()
        .parse()
        .map_err(|_| "无法读取对象大小。")?;
    if size > TEXT_LIMIT {
        return Ok(Version::other("large"));
    }
    let output = git(dir, ["cat-file", "blob", hash], None)?;
    if !output.status.success() {
        return checked(output, &[0]).map(|_| Version::other("binary"));
    }
    Ok(Version::from_bytes(output.stdout))
}

fn read(dir: &Path, file: &str, path: &Path) -> Result<Conflict> {
    let index = text(dir, &["ls-files", "--unmerged", "-z", "--", file])?;
    if index.is_empty() {
        return Err("此文件已不处于冲突状态，请刷新变更列表。".into());
    }
    let mut ours = None;
    let mut theirs = None;
    let mut can_resolve = true;
    for entry in index.split_terminator('\0') {
        let Some((header, name)) = entry.split_once('\t') else {
            continue;
        };
        if name != file {
            return Err("请选择具体的冲突文件。".into());
        }
        let mut fields = header.split_whitespace();
        let (Some(mode), Some(hash), Some(stage)) = (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        can_resolve &= mode != "160000";
        match stage {
            "2" => ours = Some((mode, hash)),
            "3" => theirs = Some((mode, hash)),
            _ => {}
        }
    }

    let mut revision = DefaultHasher::new();
    index.hash(&mut revision);
    let working = match fs::symlink_metadata(path) {
        Ok(meta) => {
            meta.len().hash(&mut revision);
            meta.modified().ok().hash(&mut revision);
            if meta.is_file() && meta.len() <= TEXT_LIMIT {
                let bytes = fs::read(path).map_err(|err| err.to_string())?;
                bytes.hash(&mut revision);
                Version::from_bytes(bytes)
            } else {
                Version::other(if meta.is_file() { "large" } else { "special" })
            }
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Version::other("deleted"),
        Err(err) => return Err(err.to_string()),
    };
    can_resolve &= !path.is_dir();
    let attributes = text(
        dir,
        &["check-attr", "-z", "conflict-marker-size", "--", file],
    )?;
    let marker_size = attributes
        .split('\0')
        .nth(2)
        .and_then(|size| size.parse::<usize>().ok())
        .filter(|size| (1..=TEXT_LIMIT as usize).contains(size))
        .unwrap_or(7);
    Ok(Conflict {
        ours: blob(dir, ours)?,
        theirs: blob(dir, theirs)?,
        working,
        revision: format!("{:016x}", revision.finish()),
        can_resolve,
        marker_size,
    })
}

pub fn read_conflict(path: &str, file: &str) -> Result<Conflict> {
    let dir = Path::new(path);
    read(dir, file, &worktree_path(dir, file)?)
}

fn write_merged(path: &Path, previous: &str, merged: &str, marker_size: usize) -> Result<()> {
    if merged.contains('\0') || merged.len() > TEXT_LIMIT as usize {
        return Err("合并结果必须是 1 MiB 以内的文本。".into());
    }
    if merged.lines().any(|line| {
        ['<', '>', '|'].iter().any(|marker| {
            let count = line
                .chars()
                .take_while(|character| character == marker)
                .count();
            count == marker_size && (line.len() == count || line[count..].starts_with(' '))
        })
    }) {
        return Err("请处理合并结果中剩余的 Git 冲突标记。".into());
    }
    // Textarea normalizes line endings. Preserve an unchanged file and retain CRLF for Windows files.
    let normalized = previous.replace("\r\n", "\n").replace('\r', "\n");
    if normalized == merged {
        return Ok(());
    }
    let content = if previous.contains("\r\n") && !previous.replace("\r\n", "").contains('\n') {
        merged.replace('\n', "\r\n")
    } else {
        merged.into()
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|err| err.to_string())?
        .as_nanos();
    let temporary = path.with_file_name(format!(".git-center-{}-{stamp}.tmp", std::process::id()));
    let mut handle = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|err| err.to_string())?;
    let written = handle
        .write_all(content.as_bytes())
        .and_then(|_| handle.sync_all());
    drop(handle);
    let replaced = written
        .and_then(|_| fs::set_permissions(&temporary, fs::metadata(path)?.permissions()))
        .and_then(|_| fs::rename(&temporary, path));
    if replaced.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    replaced.map_err(|err| format!("无法保存合并结果。{err}"))
}

pub fn resolve_conflict(
    path: &str,
    file: &str,
    revision: &str,
    resolution: Resolution,
) -> Result<()> {
    let dir = Path::new(path);
    let path = worktree_path(dir, file)?;
    let conflict = read(dir, file, &path)?;
    if conflict.revision != revision {
        return Err("冲突文件已变化，请重新读取后再处理。".into());
    }
    if !conflict.can_resolve {
        return Err("子模块或目录冲突需要通过 Git 处理。".into());
    }
    match resolution {
        Resolution::Manual { text: merged } => {
            let previous = conflict
                .working
                .text
                .ok_or("此文件无法手动编辑，请选择一侧的版本。")?;
            write_merged(&path, &previous, &merged, conflict.marker_size)?;
        }
        Resolution::Ours | Resolution::Theirs => {
            let ours = matches!(resolution, Resolution::Ours);
            let version = if ours { conflict.ours } else { conflict.theirs };
            if version.kind == "deleted" {
                return text(dir, &["rm", "-f", "--", file]).map(|_| ());
            }
            let side = if ours { "--ours" } else { "--theirs" };
            text(dir, &["restore", "--worktree", side, "--", file])?;
        }
    }
    text(dir, &["add", "--", file])
        .map(|_| ())
        .map_err(|err| format!("结果已写入工作区，暂存失败。{err}"))
}
