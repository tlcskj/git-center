use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    ffi::{OsStr, OsString},
    io::{self, Write},
    path::Path,
    process::{Command, Output, Stdio},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

mod conflict;
pub use conflict::{read_conflict, resolve_conflict, Conflict, Resolution};

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub status: String,
    pub untracked: bool,
    pub conflicted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub path: String,
    pub branch: String,
    pub target: Option<String>,
    pub ahead: usize,
    pub can_push: bool,
    pub files: Vec<FileChange>,
    pub operation: Option<&'static str>,
    pub merge_message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
    pub changed: bool,
    pub conflicts: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    name: String,
    reference: String,
    current: bool,
    remote_name: Option<String>,
    remote_default: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub date: String,
    pub message: String,
    pub refs: Vec<String>,
    pub pending: bool,
    pub undo_count: Option<usize>,
}

fn git<I, S>(dir: &Path, args: I, input: Option<&str>) -> Result<Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut command = Command::new("git");
    command
        .current_dir(dir)
        .args(["--no-pager", "--literal-pathspecs"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.stdin(if input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    let mut child = command
        .spawn()
        .map_err(|err| format!("无法运行 Git。请检查 Git for Windows 是否在 PATH 中。{err}"))?;
    std::thread::scope(|scope| {
        let writer = child
            .stdin
            .take()
            .zip(input)
            .map(|(mut stdin, input)| scope.spawn(move || stdin.write_all(input.as_bytes())));
        let output = child.wait_with_output().map_err(|err| err.to_string())?;
        if let Some(writer) = writer {
            if let Err(err) = writer.join().map_err(|_| "无法写入 Git 输入。")? {
                if output.status.success() && err.kind() != io::ErrorKind::BrokenPipe {
                    return Err(err.to_string());
                }
            }
        }
        Ok(output)
    })
}

fn checked(output: Output, accepted: &[i32]) -> Result<String> {
    if output
        .status
        .code()
        .is_some_and(|code| accepted.contains(&code))
    {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let message = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    Err(if message.is_empty() {
        format!("Git 操作失败（{}）", output.status)
    } else {
        message.into()
    })
}

fn text(dir: &Path, args: &[&str]) -> Result<String> {
    checked(git(dir, args, None)?, &[0])
}

fn optional(dir: &Path, args: &[&str]) -> Option<String> {
    text(dir, args)
        .ok()
        .map(|value| value.trim_end().to_owned())
        .filter(|value| !value.is_empty())
}

fn root(dir: &Path) -> Result<String> {
    text(dir, &["rev-parse", "--show-toplevel"])
        .map(|value| value.trim_end_matches(['\n', '\r']).to_owned())
}

fn changes(dir: &Path) -> Result<Vec<FileChange>> {
    let output = text(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ],
    )?;
    Ok(output
        .split_terminator('\0')
        .filter_map(|item| {
            let status = item.get(..2)?;
            Some(FileChange {
                path: item.get(3..)?.to_owned(),
                status: status.into(),
                untracked: status == "??",
                conflicted: matches!(status, "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU"),
            })
        })
        .collect())
}

fn upstream(dir: &Path) -> Option<String> {
    optional(
        dir,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    )
}

fn first_push_remote(dir: &Path) -> Option<String> {
    // Prefer origin, or the only configured remote if it uses another name.
    let remotes = optional(dir, &["remote"])?;
    let names: Vec<_> = remotes.lines().collect();
    names
        .iter()
        .find(|name| **name == "origin")
        .copied()
        .or_else(|| (names.len() == 1).then(|| names[0]))
        .map(str::to_owned)
}

fn push_target(dir: &Path, branch: &str) -> Option<(String, String, bool)> {
    let remote = optional(
        dir,
        &["config", "--get", &format!("branch.{branch}.remote")],
    );
    let merge = optional(dir, &["config", "--get", &format!("branch.{branch}.merge")]);
    if let (Some(remote), Some(merge)) = (remote, merge) {
        if remote != "." && merge.starts_with("refs/heads/") {
            return Some((remote, merge, false));
        }
        return None;
    }
    first_push_remote(dir).map(|remote| (remote, format!("refs/heads/{branch}"), true))
}

fn pending(dir: &Path) -> HashSet<String> {
    if upstream(dir).is_none() {
        return HashSet::new();
    }
    optional(dir, &["rev-list", "@{upstream}..HEAD"])
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

pub fn clone_repository(source: &str, parent: &str, folder: &str) -> Result<String> {
    let source = source.trim();
    let parent = Path::new(parent.trim());
    let folder = folder.trim();
    if source.is_empty() || source.starts_with('-') || source.chars().any(char::is_control) {
        return Err("请填写有效的仓库地址。".into());
    }
    if let Some((scheme, _)) = source.split_once("://") {
        if !matches!(scheme, "http" | "https" | "ssh" | "git" | "file") {
            return Err("请使用 HTTPS、SSH 或本地仓库路径。".into());
        }
    } else if source.split_once(':').is_some_and(|(_, path)| path.starts_with(':')) {
        return Err("请填写有效的仓库地址。".into());
    }
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("请选择已存在的本地父目录。".into());
    }
    if folder.is_empty()
        || folder.ends_with('.')
        || folder.eq_ignore_ascii_case(".git")
        || folder.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || folder.chars().any(char::is_control)
    {
        return Err("请填写有效的单层文件夹名称。".into());
    }
    let destination = parent.join(folder);
    if destination.is_symlink() {
        return Err("目标文件夹为符号链接，请更换名称。".into());
    }
    if destination.try_exists().map_err(|err| err.to_string())? {
        let mut entries = std::fs::read_dir(&destination)
            .map_err(|err| format!("无法读取目标目录，请检查文件夹名称。{err}"))?;
        if entries.next().is_some() {
            return Err("目标文件夹已有内容，请选择空文件夹或更换名称。".into());
        }
    }
    text(parent, &["clone", "--quiet", "--", source, folder])?;
    Ok(destination.to_string_lossy().into_owned())
}

pub fn inspect(path: &str) -> Result<Repository> {
    let path = root(Path::new(path))?;
    let dir = Path::new(&path);
    let branch = optional(dir, &["symbolic-ref", "--short", "HEAD"]);
    let tracking = upstream(dir);
    let ahead = pending(dir).len();
    let target = branch
        .as_ref()
        .and_then(|branch| push_target(dir, branch))
        .map(|(remote, reference, _)| {
            format!("{remote}/{}", reference.trim_start_matches("refs/heads/"))
        });
    let can_push = branch.is_some()
        && target.is_some()
        && (tracking.is_none() || ahead > 0)
        && optional(dir, &["rev-parse", "--verify", "HEAD"]).is_some();
    let operation = operation(dir);
    let merge_message = if operation == Some("merge") {
        let path = optional(
            dir,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                "MERGE_MSG",
            ],
        );
        let raw = path
            .and_then(|path| std::fs::read_to_string(path).ok())
            .unwrap_or_default();
        let stripped = git(dir, ["stripspace", "--strip-comments"], Some(&raw))
            .and_then(|output| checked(output, &[0]))
            .unwrap_or_default();
        Some(if stripped.trim().is_empty() {
            "合并分支".into()
        } else {
            stripped.trim_end().into()
        })
    } else {
        None
    };
    Ok(Repository {
        branch: branch.unwrap_or_else(|| "分离 HEAD".into()),
        target,
        ahead,
        can_push,
        files: changes(dir)?,
        operation,
        merge_message,
        path,
    })
}

fn operation(dir: &Path) -> Option<&'static str> {
    let git_dir = optional(dir, &["rev-parse", "--absolute-git-dir"])?;
    for (name, marker) in [
        ("rebase", "rebase-merge"),
        ("rebase", "rebase-apply"),
        ("merge", "MERGE_HEAD"),
        ("cherry-pick", "CHERRY_PICK_HEAD"),
        ("revert", "REVERT_HEAD"),
        ("sequencer", "sequencer"),
    ] {
        if Path::new(&git_dir).join(marker).exists() {
            return Some(name);
        }
    }
    None
}

pub fn branches(path: &str) -> Result<Vec<Branch>> {
    let dir = Path::new(path);
    let remotes = text(dir, &["remote"])?;
    let output = text(
        dir,
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(HEAD)%00%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let refs: Vec<_> = output
        .lines()
        .filter_map(|row| {
            let mut fields = row.split('\0');
            Some((fields.next()?, fields.next()? == "*", fields.next()?))
        })
        .collect();
    let defaults: HashSet<_> = refs
        .iter()
        .filter_map(|(reference, _, target)| {
            (reference.starts_with("refs/remotes/")
                && reference.ends_with("/HEAD")
                && !target.is_empty())
            .then_some(*target)
        })
        .collect();
    Ok(refs
        .into_iter()
        .filter_map(|(reference, current, target)| {
            if !target.is_empty() {
                return None;
            }
            let (name, remote_name) = if let Some(name) = reference.strip_prefix("refs/remotes/") {
                let remote = remotes
                    .lines()
                    .filter(|remote| {
                        name.strip_prefix(*remote)
                            .is_some_and(|suffix| suffix.starts_with('/'))
                    })
                    .max_by_key(|remote| remote.len())
                    .or_else(|| name.split_once('/').map(|(remote, _)| remote))?;
                (name, Some(remote.to_owned()))
            } else {
                (reference.strip_prefix("refs/heads/")?, None)
            };
            Some(Branch {
                name: name.into(),
                reference: reference.into(),
                current,
                remote_name,
                remote_default: defaults.contains(reference),
            })
        })
        .collect())
}

fn known_branch(path: &str, reference: &str) -> Result<Branch> {
    branches(path)?
        .into_iter()
        .find(|branch| branch.reference == reference)
        .ok_or_else(|| "该分支已不存在，请重新打开分支列表。".into())
}

pub fn switch_branch(path: &str, reference: &str) -> Result<()> {
    let dir = Path::new(path);
    if operation(dir).is_some() {
        return Err("请先完成当前 Git 操作，再切换分支。".into());
    }
    let branch = known_branch(path, reference)?;
    let mut args = vec![
        "switch",
        "--no-guess",
        "--no-overwrite-ignore",
        "--no-recurse-submodules",
    ];
    if let Some(remote) = &branch.remote_name {
        let local = branch
            .name
            .strip_prefix(remote)
            .and_then(|name| name.strip_prefix('/'))
            .ok_or("无法识别远程分支名称。")?;
        if let Some(existing) = branches(path)?
            .into_iter()
            .find(|candidate| candidate.remote_name.is_none() && candidate.name == local)
        {
            let local_ref = format!("{}@{{upstream}}", existing.name);
            let upstream = optional(dir, &["rev-parse", "--symbolic-full-name", &local_ref]);
            if upstream.as_deref() != Some(reference) {
                return Err(format!(
                    "本地同名分支 {local} 跟踪的是其他分支。请从本地分支列表选择。"
                ));
            }
            args.extend(["--", local]);
        } else {
            args.extend(["--track", "-c", local, "--", reference]);
        }
    } else {
        args.extend(["--", branch.name.as_str()]);
    }
    text(dir, &args).map(|_| ())
}

pub fn merge_branch(path: &str, reference: &str) -> Result<bool> {
    let dir = Path::new(path);
    let branch = known_branch(path, reference)?;
    if branch.current || optional(dir, &["symbolic-ref", "--quiet", "HEAD"]).is_none() {
        return Err("请在本地分支上选择要合入的其他分支。".into());
    }
    if operation(dir).is_some() || !changes(dir)?.is_empty() {
        return Err("请先处理当前 Git 操作，并提交或移走工作区的改动，再合并分支。".into());
    }
    let output = git(
        dir,
        [
            "merge",
            "--no-edit",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--",
            reference,
        ],
        None,
    )?;
    if !output.status.success()
        && operation(dir) == Some("merge")
        && changes(dir)?.iter().any(|file| file.conflicted)
    {
        return Ok(false);
    }
    checked(output, &[0]).map(|_| true)
}

fn validate_selection(dir: &Path, selected: &[String]) -> Result<Vec<FileChange>> {
    if selected.is_empty() {
        return Err("请先勾选变更文件。".into());
    }
    let available = changes(dir)?;
    selected
        .iter()
        .map(|path| {
            available
                .iter()
                .find(|change| &change.path == path)
                .cloned()
                .ok_or_else(|| format!("文件已不在变更列表中，请刷新后重试。{path}"))
        })
        .collect()
}

const DIFF_OPTIONS: &[&str] = &[
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "-U3",
];

fn working_diff(dir: &Path, file: &FileChange, has_head: bool) -> Result<String> {
    if file.untracked || !has_head {
        if !dir.join(&file.path).exists() {
            return text(dir, &["diff", "--cached", "--no-color", "--", &file.path]);
        }
        let args = [
            vec!["diff", "--no-index"],
            DIFF_OPTIONS.to_vec(),
            vec!["--", "/dev/null", &file.path],
        ]
        .concat();
        return checked(git(dir, args, None)?, &[0, 1]);
    }
    text(
        dir,
        &[
            vec!["diff"],
            DIFF_OPTIONS.to_vec(),
            vec!["HEAD", "--", &file.path],
        ]
        .concat(),
    )
}

pub fn diff(path: &str, file: &str) -> Result<String> {
    let dir = Path::new(path);
    let files = validate_selection(dir, &[file.to_owned()])?;
    working_diff(
        dir,
        &files[0],
        optional(dir, &["rev-parse", "--verify", "HEAD"]).is_some(),
    )
}

pub fn selection_diff(path: &str, selected: &[String], limit: usize) -> Result<String> {
    let dir = Path::new(path);
    let selected = validate_selection(dir, selected)?;
    let has_head = optional(dir, &["rev-parse", "--verify", "HEAD"]).is_some();
    let mut output = String::new();
    let mut capacity = limit;
    for file in selected {
        if capacity == 0 {
            break;
        }
        let patch = working_diff(dir, &file, has_head)?;
        let before = output.len();
        output.extend(patch.chars().take(capacity));
        capacity -= output[before..].chars().count();
    }
    if output.trim().is_empty() {
        Err("所选文件没有可用于生成的差异。".into())
    } else {
        Ok(output)
    }
}

pub fn commit(
    path: &str,
    selected: &[String],
    message: &str,
    finish_merge: bool,
) -> Result<String> {
    let dir = Path::new(path);
    if message.trim().is_empty() {
        return Err("请填写提交信息。".into());
    }
    let operation = operation(dir);
    if finish_merge {
        if operation != Some("merge") {
            return Err("当前合并状态已变化，请先刷新。".into());
        }
        if changes(dir)?.iter().any(|file| file.conflicted) {
            return Err("请先处理所有冲突文件。".into());
        }
        checked(
            git(
                dir,
                ["commit", "--file=-", "--cleanup=strip"],
                Some(message),
            )?,
            &[0],
        )?;
        return text(dir, &["rev-parse", "--short", "HEAD"]).map(|hash| hash.trim().into());
    }
    if operation.is_some() {
        return Err("仓库有未完成的 Git 操作，请先刷新并完成当前操作。".into());
    }
    if changes(dir)?.iter().any(|file| file.conflicted) {
        return Err("请先处理所有冲突文件。".into());
    }
    let files = validate_selection(dir, selected)?;
    let new_paths: Vec<_> = files
        .iter()
        .filter(|file| file.untracked)
        .map(|file| file.path.as_str())
        .collect();
    if !new_paths.is_empty() {
        text(
            dir,
            &[&["add", "--intent-to-add", "--"][..], &new_paths].concat(),
        )?;
    }
    let args: Vec<_> = [
        vec!["commit", "--only", "--file=-", "--cleanup=strip", "--"],
        selected.iter().map(String::as_str).collect(),
    ]
    .concat();
    let result = git(dir, args, Some(message)).and_then(|output| checked(output, &[0]));
    if result.is_err() && !new_paths.is_empty() {
        // Only undo intent-to-add entries created for this attempt.
        let cleanup = (|| {
            for path in new_paths {
                let diff = git(dir, ["diff", "--cached", "--quiet", "--", path], None)?;
                if diff.status.success() {
                    text(
                        dir,
                        &["rm", "--cached", "-q", "--ignore-unmatch", "--", path],
                    )?;
                } else {
                    checked(diff, &[1])?;
                }
            }
            Ok::<_, String>(())
        })();
        if let (Err(error), Err(cleanup_error)) = (&result, cleanup) {
            return Err(format!(
                "{error}\n清理本次新增文件的暂存条目失败。{cleanup_error}"
            ));
        }
    }
    result?;
    text(dir, &["rev-parse", "--short", "HEAD"]).map(|hash| hash.trim().to_owned())
}

pub fn pull(path: &str) -> Result<PullResult> {
    let dir = Path::new(path);
    let branch =
        optional(dir, &["symbolic-ref", "--short", "HEAD"]).ok_or("请切换到分支后再拉取。")?;
    if operation(dir).is_some() {
        return Err("请先完成当前 Git 操作，再拉取远程更新。".into());
    }
    let tracking = upstream(dir);
    let target = if tracking.is_none() {
        Some(push_target(dir, &branch).ok_or("请先为当前分支配置一个远程仓库，再拉取更新。")?)
    } else {
        None
    };
    let before = optional(dir, &["rev-parse", "--verify", "HEAD"]);
    let mut args = vec![
        "pull",
        "--no-rebase",
        "--no-edit",
        "--no-autostash",
        "--no-recurse-submodules",
    ];
    if target.is_some() {
        args.push("--set-upstream");
    }
    if let Some((remote, merge_ref, _)) = &target {
        args.push(remote);
        args.push(merge_ref);
    }
    let output = git(dir, args, None)?;
    let conflicts =
        operation(dir) == Some("merge") && changes(dir)?.iter().any(|file| file.conflicted);
    if !output.status.success() {
        if conflicts {
            return Ok(PullResult {
                changed: false,
                conflicts: true,
            });
        }
        checked(output, &[0])?;
    }
    let after = optional(dir, &["rev-parse", "--verify", "HEAD"]);
    Ok(PullResult {
        changed: before != after,
        conflicts,
    })
}

pub fn push(path: &str) -> Result<()> {
    let dir = Path::new(path);
    let branch =
        optional(dir, &["symbolic-ref", "--short", "HEAD"]).ok_or("请切换到分支后再推送。")?;
    let (remote, merge_ref, set_upstream) =
        push_target(dir, &branch).ok_or("请先为当前分支配置一个远程仓库。")?;
    let refspec = format!("HEAD:{merge_ref}");
    let mut args = vec!["push"];
    if set_upstream {
        args.push("--set-upstream");
    }
    args.extend(["--", &remote, &refspec]);
    text(dir, &args)?;
    Ok(())
}

// Limit undo to the current branch's first-parent history that is absent from known remote refs.
fn undo_candidates(dir: &Path, head: &str) -> Result<Vec<String>> {
    let mut args = vec!["rev-list", "--first-parent", head, "--not", "--remotes"];
    let tracking = optional(dir, &["rev-parse", "--verify", "@{upstream}"]);
    if let Some(tracking) = &tracking {
        args.push(tracking);
    }
    Ok(text(dir, &args)?.lines().map(str::to_owned).collect())
}

pub fn undo_commits(path: &str, branch: &str, head: &str, hash: &str, count: usize) -> Result<()> {
    let dir = Path::new(path);
    let reference = optional(dir, &["symbolic-ref", "--quiet", "HEAD"])
        .filter(|reference| reference.strip_prefix("refs/heads/") == Some(branch))
        .ok_or("当前分支已变化，请重新打开提交历史。")?;
    if operation(dir).is_some() || !text(dir, &["ls-files", "--unmerged", "-z"])?.is_empty() {
        return Err("请先完成当前 Git 操作并解决文件冲突。".into());
    }
    let actual_head = text(dir, &["rev-parse", "--verify", "HEAD"])?;
    if actual_head.trim() != head {
        return Err("分支已有新的提交，请重新打开提交历史。".into());
    }
    let commits = undo_candidates(dir, head)?;
    if count
        .checked_sub(1)
        .and_then(|index| commits.get(index))
        .map(String::as_str)
        != Some(hash)
    {
        return Err("这些提交已无法撤销，请重新打开提交历史。".into());
    }

    // Read real parents so a shallow boundary is never mistaken for the root commit.
    let commit = text(dir, &["cat-file", "commit", hash])?;
    let parent = commit
        .lines()
        .take_while(|line| !line.is_empty())
        .find_map(|line| line.strip_prefix("parent "));
    let mut transaction = format!("update ORIG_HEAD {head}\n");
    if let Some(parent) = parent {
        text(dir, &["cat-file", "-e", parent])
            .map_err(|_| "历史不完整，请获取更早的提交后重试。")?;
        transaction.push_str(&format!("update {reference} {parent} {head}\n"));
    } else {
        transaction.push_str(&format!("delete {reference} {head}\n"));
    }
    // Move only refs. The exact index and working tree are preserved, including unrelated edits.
    checked(
        git(
            dir,
            [
                "update-ref",
                "-m",
                "Git Center: undo local commits",
                "--stdin",
            ],
            Some(&transaction),
        )?,
        &[0],
    )?;
    Ok(())
}

pub fn history(path: &str, skip: usize) -> Result<Vec<Commit>> {
    let dir = Path::new(path);
    let mut args = vec![
        "log",
        "--topo-order",
        "-z",
        "--max-count=100",
        "--format=%H%x00%P%x00%an%x00%aI%x00%B%x00%D",
        "--decorate=full",
        "--exclude=refs/stash",
        "--all",
    ];
    if optional(dir, &["rev-parse", "--verify", "HEAD"]).is_some() {
        args.push("HEAD");
    } else if optional(
        dir,
        &["for-each-ref", "--count=1", "refs/heads", "refs/remotes"],
    )
    .is_none()
    {
        return Ok(Vec::new());
    }
    let offset = format!("--skip={skip}");
    args.push(&offset);
    let pending = pending(dir);
    let undo_counts: HashMap<_, _> = if let (None, Some(head), Some(_)) = (
        operation(dir),
        optional(dir, &["rev-parse", "--verify", "HEAD"]),
        optional(dir, &["symbolic-ref", "--quiet", "HEAD"]),
    ) {
        if !text(dir, &["ls-files", "--unmerged", "-z"])?.is_empty() {
            HashMap::new()
        } else {
            undo_candidates(dir, &head)?
                .into_iter()
                .enumerate()
                .map(|(index, hash)| (hash, index + 1))
                .collect()
        }
    } else {
        HashMap::new()
    };
    let output = text(dir, &args)?;
    let tokens: Vec<_> = output.split_terminator('\0').collect();
    Ok(tokens
        .chunks_exact(6)
        .map(|row| Commit {
            hash: row[0].into(),
            parents: row[1].split_whitespace().map(str::to_owned).collect(),
            author: row[2].into(),
            date: row[3].into(),
            message: row[4].trim_end().into(),
            refs: row[5]
                .split(", ")
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .collect(),
            pending: pending.contains(row[0]),
            undo_count: undo_counts.get(row[0]).copied(),
        })
        .collect())
}

fn commit_args(dir: &Path, hash: &str, options: &[&str]) -> Result<Vec<OsString>> {
    if !(40..=64).contains(&hash.len()) || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("无效的提交哈希。".into());
    }
    let parents = text(dir, &["rev-list", "--parents", "-n", "1", hash])?;
    let args = if let Some(parent) = parents.split_whitespace().nth(1) {
        [vec!["diff"], options.to_vec(), vec![parent, hash, "--"]].concat()
    } else {
        [
            vec!["show", "--root", "--format="],
            options.to_vec(),
            vec![hash, "--"],
        ]
        .concat()
    };
    Ok(args.into_iter().map(OsString::from).collect())
}

pub fn commit_files(path: &str, hash: &str) -> Result<Vec<FileChange>> {
    let dir = Path::new(path);
    let args = commit_args(dir, hash, &["--name-status", "--no-renames", "-z"])?;
    let output = checked(git(dir, args, None)?, &[0])?;
    let items: Vec<_> = output.split_terminator('\0').collect();
    Ok(items
        .chunks_exact(2)
        .map(|item| FileChange {
            path: item[1].into(),
            status: item[0].trim_start_matches('\n').into(),
            untracked: false,
            conflicted: false,
        })
        .collect())
}

pub fn commit_diff(path: &str, hash: &str, file: &str) -> Result<String> {
    let dir = Path::new(path);
    let mut args = commit_args(dir, hash, DIFF_OPTIONS)?;
    args.push(file.into());
    checked(git(dir, args, None)?, &[0])
}

#[cfg(test)]
mod remote_tests {
    use super::*;
    use std::{
        fs,
        path::{Path, PathBuf},
        process::Command,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Sandbox(PathBuf);

    impl Sandbox {
        fn new() -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir()
                .join(format!("git-center-pull-{}-{stamp}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn join(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run_git(dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .current_dir(dir)
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn configure(dir: &Path) {
        run_git(dir, &["config", "user.name", "Git Center Test"]);
        run_git(dir, &["config", "user.email", "git-center@example.invalid"]);
    }

    fn write(dir: &Path, name: &str, text: &str) {
        fs::write(dir.join(name), text).unwrap();
    }

    fn read_normalized(dir: &Path, name: &str) -> String {
        fs::read_to_string(dir.join(name))
            .unwrap()
            .replace("\r\n", "\n")
    }

    fn commit_all(dir: &Path, message: &str) {
        run_git(dir, &["add", "-A"]);
        run_git(dir, &["commit", "-m", message]);
    }

    fn seed(box_path: &Sandbox) -> (PathBuf, PathBuf) {
        let remote = box_path.join("remote.git");
        let seed = box_path.join("seed");
        run_git(
            &box_path.0,
            &[
                "init",
                "--bare",
                "--initial-branch=master",
                remote.to_str().unwrap(),
            ],
        );
        run_git(
            &box_path.0,
            &["init", "--initial-branch=master", seed.to_str().unwrap()],
        );
        configure(&seed);
        write(&seed, "visible.txt", "initial\n");
        commit_all(&seed, "initial");
        run_git(
            &seed,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        run_git(&seed, &["push", "-u", "origin", "master"]);
        (remote, seed)
    }

    fn clone(box_path: &Sandbox, remote: &Path, name: &str) -> PathBuf {
        let target = box_path.join(name);
        run_git(
            &box_path.0,
            &["clone", remote.to_str().unwrap(), target.to_str().unwrap()],
        );
        configure(&target);
        target
    }

    #[test]
    fn clone_opens_worktree_and_protects_existing_content() {
        let sandbox = Sandbox::new();
        let (remote, _) = seed(&sandbox);
        let source = remote.to_str().unwrap();
        let parent = sandbox.0.to_str().unwrap();
        let name = "项目 副本";
        let path = clone_repository(source, parent, name).unwrap();
        let repo = inspect(&path).unwrap();
        assert_eq!(repo.branch, "master");
        assert_eq!(repo.target.as_deref(), Some("origin/master"));
        assert!(clone_repository(source, parent, name).is_err());
        assert_eq!(read_normalized(Path::new(&path), "visible.txt"), "initial\n");
        for invalid in ["..", "../other", "a/b", ".git", "D:other"] {
            assert!(clone_repository(source, parent, invalid).is_err());
        }
        fs::create_dir(sandbox.join("empty")).unwrap();
        assert!(clone_repository("--help", parent, "empty").is_err());
        assert!(clone_repository(source, parent, "empty").is_ok());
    }

    #[test]
    fn pull_without_upstream_binds_tracking_branch() {
        let box_path = Sandbox::new();
        let (remote, _) = seed(&box_path);
        let consumer = clone(&box_path, &remote, "consumer");
        let peer = clone(&box_path, &remote, "peer");
        run_git(&consumer, &["branch", "--unset-upstream"]);
        write(&peer, "remote.txt", "from peer\n");
        commit_all(&peer, "peer update");
        run_git(&peer, &["push"]);

        let result = pull(consumer.to_str().unwrap()).unwrap();
        assert!(result.changed);
        assert!(!result.conflicts);
        assert_eq!(read_normalized(&consumer, "remote.txt"), "from peer\n");
        let remote_config =
            optional(&consumer, &["config", "--get", "branch.master.remote"]).unwrap();
        assert_eq!(remote_config, "origin");
    }

    #[test]
    fn pull_preserves_unrelated_working_changes() {
        let box_path = Sandbox::new();
        let (remote, seed) = seed(&box_path);
        write(&seed, "other.txt", "initial\n");
        commit_all(&seed, "add other");
        run_git(&seed, &["push"]);
        let work = clone(&box_path, &remote, "work");
        let peer = clone(&box_path, &remote, "peer");
        write(&work, "visible.txt", "local edit\n");
        write(&peer, "other.txt", "remote edit\n");
        commit_all(&peer, "remote edit");
        run_git(&peer, &["push"]);

        let result = pull(work.to_str().unwrap()).unwrap();
        assert!(result.changed);
        assert!(!result.conflicts);
        assert_eq!(read_normalized(&work, "visible.txt"), "local edit\n");
        assert_eq!(read_normalized(&work, "other.txt"), "remote edit\n");
    }

    #[test]
    fn pull_reports_conflict_for_existing_merge_editor() {
        let box_path = Sandbox::new();
        let (remote, _) = seed(&box_path);
        let work = clone(&box_path, &remote, "work");
        let peer = clone(&box_path, &remote, "peer");
        write(&work, "visible.txt", "local\n");
        commit_all(&work, "local change");
        write(&peer, "visible.txt", "remote\n");
        commit_all(&peer, "remote change");
        run_git(&peer, &["push"]);

        let result = pull(work.to_str().unwrap()).unwrap();
        assert!(!result.changed);
        assert!(result.conflicts);
        assert_eq!(operation(&work), Some("merge"));
        let merged = fs::read_to_string(work.join("visible.txt")).unwrap();
        assert!(merged.contains("<<<<<<<"));
        assert!(merged.contains("======="));
        assert!(merged.contains(">>>>>>>"));
    }
}
