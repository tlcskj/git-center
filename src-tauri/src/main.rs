#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod ai;
mod git;

use tauri::AppHandle;

type Result<T> = std::result::Result<T, String>;

async fn background<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn clone_repository(source: String, parent: String, folder: String) -> Result<String> {
    background(move || git::clone_repository(&source, &parent, &folder)).await
}

#[tauri::command]
async fn inspect_repository(path: String) -> Result<git::Repository> {
    background(move || git::inspect(&path)).await
}

#[tauri::command]
async fn working_diff(path: String, file: String) -> Result<String> {
    background(move || git::diff(&path, &file)).await
}

#[tauri::command]
async fn create_commit(
    path: String,
    files: Vec<String>,
    message: String,
    finish_merge: bool,
) -> Result<String> {
    background(move || git::commit(&path, &files, &message, finish_merge)).await
}

#[tauri::command]
async fn list_branches(path: String) -> Result<Vec<git::Branch>> {
    background(move || git::branches(&path)).await
}

#[tauri::command]
async fn switch_branch(path: String, reference: String) -> Result<()> {
    background(move || git::switch_branch(&path, &reference)).await
}

#[tauri::command]
async fn merge_branch(path: String, reference: String) -> Result<bool> {
    background(move || git::merge_branch(&path, &reference)).await
}

#[tauri::command]
async fn read_conflict(path: String, file: String) -> Result<git::Conflict> {
    background(move || git::read_conflict(&path, &file)).await
}

#[tauri::command]
async fn resolve_conflict(
    path: String,
    file: String,
    revision: String,
    resolution: git::Resolution,
) -> Result<()> {
    background(move || git::resolve_conflict(&path, &file, &revision, resolution)).await
}

#[tauri::command]
async fn push_commits(path: String) -> Result<()> {
    background(move || git::push(&path)).await
}

#[tauri::command]
async fn pull_commits(path: String) -> Result<git::PullResult> {
    background(move || git::pull(&path)).await
}

#[tauri::command]
async fn commit_history(path: String, skip: usize) -> Result<Vec<git::Commit>> {
    background(move || git::history(&path, skip)).await
}

#[tauri::command]
async fn undo_commits(
    path: String,
    branch: String,
    head: String,
    hash: String,
    count: usize,
) -> Result<()> {
    background(move || git::undo_commits(&path, &branch, &head, &hash, count)).await
}

#[tauri::command]
async fn history_files(path: String, hash: String) -> Result<Vec<git::FileChange>> {
    background(move || git::commit_files(&path, &hash)).await
}

#[tauri::command]
async fn history_diff(path: String, hash: String, file: String) -> Result<String> {
    background(move || git::commit_diff(&path, &hash, &file)).await
}

#[tauri::command]
async fn read_ai_settings(app: AppHandle) -> Result<ai::PublicSettings> {
    background(move || ai::load_public(&app)).await
}

#[tauri::command]
async fn save_ai_settings(
    app: AppHandle,
    settings: ai::Settings,
    api_key: Option<String>,
) -> Result<ai::PublicSettings> {
    background(move || ai::save(&app, settings, api_key.as_deref())).await
}

#[tauri::command]
async fn fetch_ai_models(base_url: String, api_key: Option<String>) -> Result<Vec<String>> {
    ai::models(base_url, api_key.as_deref()).await
}

#[tauri::command]
async fn generate_commit_message(
    app: AppHandle,
    path: String,
    files: Vec<String>,
) -> Result<String> {
    let (settings, diff) = background(move || {
        let settings = ai::load(&app)?;
        let diff = git::selection_diff(&path, &files, settings.max_diff_chars)?;
        Ok((settings, diff))
    })
    .await?;
    ai::generate(settings, diff).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            clone_repository,
            inspect_repository,
            working_diff,
            create_commit,
            list_branches,
            switch_branch,
            merge_branch,
            read_conflict,
            resolve_conflict,
            pull_commits,
            push_commits,
            commit_history,
            undo_commits,
            history_files,
            history_diff,
            read_ai_settings,
            save_ai_settings,
            fetch_ai_models,
            generate_commit_message
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Git Center");
}
