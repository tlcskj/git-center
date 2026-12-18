import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { emptyState, escapeHtml, icon, renderPatch, type FileChange } from './diff';
import { drawGraph, type Commit } from './graph';
import { setupHistoryDivider } from './history-divider';
import { setupRepositoryDialogs } from './repository-dialogs';

interface Repository {
  path: string;
  branch: string;
  target: string | null;
  ahead: number;
  canPush: boolean;
  files: FileChange[];
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'sequencer' | null;
  mergeMessage: string | null;
}

interface PullResult {
  changed: boolean;
  conflicts: boolean;
}

interface AiSettings {
  baseUrl: string;
  model: string;
  rules: string;
  maxTokens: number;
  maxDiffChars: number;
  timeoutSeconds: number;
  apiKey: string;
  hasApiKey: boolean;
}

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);
const input = (id: string) => get<HTMLInputElement>(id);
const dialog = (id: string) => get<HTMLDialogElement>(id);
const message = get<HTMLTextAreaElement>('message');
const fileList = get('file-list');
const diff = get('diff-body');
const allFiles = input('all-files');
const menu = get<HTMLDetailsElement>('repo-menu');
const selected = new Set<string>();
let repo: Repository | null = null;
let active: string | null = null;
let patch = '';
let diffRevision = 0;
let busy = false;
let sideBySide = false;
let history: Commit[] = [];
let currentCommit: Commit | null = null;
let historyRevision = 0;
let historyDiffRevision = 0;
let historyLoadRevision = 0;

function notify(text: string, error = false, output = '') {
  get('status').textContent = text;
  get('status').parentElement?.classList.toggle('error', error);
  get('status-icon').innerHTML = icon(error ? 'alert' : 'check');
  const details = get<HTMLDetailsElement>('status-details');
  details.open = false;
  details.hidden = !output;
  get('status-output').textContent = output;
}

function pushFailureSummary(output: string) {
  return /^\s*!\s+\[rejected\][^\r\n]*\((?:fetch first|non-fast-forward)\)\s*$/m.test(output)
    ? '推送被拒绝。请先获取并合入远程分支的更新，再重试推送。'
    : '推送失败，原因见错误详情。';
}

async function run(action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  sync();
  try {
    await action();
  } catch (error) {
    notify(String(error), true);
  } finally {
    busy = false;
    sync();
  }
}

function sync() {
  const count = selected.size;
  const files = repo?.files ?? [];
  const conflicts = files.filter(file => file.conflicted).length;
  const merging = repo?.operation === 'merge';
  const selecting = !busy && !repo?.operation && !conflicts;
  allFiles.checked = count > 0 && count === files.length;
  allFiles.indeterminate = count > 0 && count < files.length;
  allFiles.disabled = !selecting || files.length === 0;
  get('file-count').textContent = String(files.length);
  get('selection').textContent = merging ? '提交暂存区中的合并结果' : '已选 ' + count + ' 个文件';
  get('message-count').textContent = Array.from(message.value).length + ' 字';
  get('message-hint').textContent = merging ? '合并提交包括当前暂存区中的所有改动' : 'AI 根据本次勾选的文件生成提交信息';
  const notice = get('operation-notice');
  notice.hidden = !conflicts && !repo?.operation;
  notice.textContent = conflicts ? '有 ' + conflicts + ' 个冲突文件。点击左侧文件打开冲突编辑器。' : merging
    ? '合并结果已准备就绪。核对暂存内容后，可以完成合并提交。'
    : '仓库正在执行 ' + (repo?.operation ?? '') + '。可在这里解决冲突，然后通过 Git 继续。';
  const ahead = repo?.ahead ?? 0;
  get('ahead').classList.toggle('quiet', Boolean(repo && !ahead && !repo.canPush && repo.target));
  get('ahead-text').textContent = !repo ? '未打开仓库' : ahead ? ahead + ' 个待推送'
    : repo.canPush ? '可发布分支' : repo.target ? '无待推送提交' : '暂无推送目标';
  button('pull').disabled = busy || !repo?.target || Boolean(repo.operation) || conflicts > 0;
  button('push').disabled = busy || !repo?.canPush || Boolean(repo.operation) || conflicts > 0;
  button('refresh').disabled = busy || !repo;
  button('open-history').disabled = busy || !repo;
  button('open-branches').disabled = busy || !repo;
  button('commit').disabled = !message.value.trim() || (merging ? busy || conflicts > 0 : !selecting || !count);
  get('commit-label').textContent = merging ? '完成合并提交' : '提交';
  get('commit-push-label').textContent = merging ? '完成合并并推送' : '提交并推送';
  button('commit-push').disabled = button('commit').disabled || !repo?.target;
  button('generate').disabled = !selecting || !count;
  button('open-repo').disabled = busy || !isTauri();
  button('settings').disabled = busy || !isTauri();
  fileList.querySelectorAll('input').forEach(control => { control.disabled = !selecting; });
  fileList.querySelectorAll<HTMLButtonElement>('.conflict-file-button').forEach(control => { control.disabled = busy; });
}

function selectRow(list: HTMLElement, control: HTMLButtonElement) {
  const previous = list.querySelector('[aria-pressed="true"]');
  previous?.setAttribute('aria-pressed', 'false');
  previous?.parentElement?.classList.remove('active');
  control.setAttribute('aria-pressed', 'true');
  if (list === fileList) control.parentElement?.classList.add('active');
}

function fileKind(file: FileChange) {
  if (file.conflicted) return 'U';
  if (file.untracked || file.status.includes('A')) return 'A';
  if (file.status.endsWith('D') || (file.status.includes('D') && file.status.endsWith(' '))) return 'D';
  return 'M';
}

function renderFiles() {
  fileList.replaceChildren();
  const files = repo?.files ?? [];
  if (!files.length) {
    fileList.innerHTML = emptyState(repo ? '没有待提交的改动' : '暂无仓库');
    return;
  }
  for (const [kind, label] of [['U', '冲突'], ['M', '已修改'], ['A', '新增'], ['D', '已删除']]) {
    const group = files.filter(file => fileKind(file) === kind);
    if (!group.length) continue;
    const heading = document.createElement('p');
    heading.className = 'cluster file-group';
    heading.textContent = label + ' ' + group.length;
    fileList.append(heading);
    for (const file of group) {
      const slash = file.path.lastIndexOf('/');
      const name = file.path.slice(slash + 1);
      const folder = slash !== -1 ? file.path.slice(0, slash + 1) : '仓库根目录';
      const row = document.createElement('div');
      row.className = 'file-row';
      row.classList.toggle('active', file.path === active);
      row.innerHTML = (file.conflicted ? '<span class="conflict-file-indicator" aria-hidden="true">!</span>'
        : '<input type="checkbox" class="select-box" aria-label="提交 ' + escapeHtml(file.path) + '">')
        + '<button type="button" class="file-button">' + icon('file') + '<span class="file-text">'
        + '<span class="file-name ellipsis">' + escapeHtml(name) + '</span><span class="file-path ellipsis">' + escapeHtml(folder) + '</span></span>'
        + '<span class="file-flag ' + (kind === 'A' ? 'new' : kind === 'D' || kind === 'U' ? 'deleted' : '') + '" title="' + label + '">' + kind + '</span></button>';
      const checkbox = row.querySelector('input');
      if (checkbox) {
        checkbox.checked = selected.has(file.path);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) selected.add(file.path);
          else selected.delete(file.path);
          sync();
        });
      }
      const control = row.querySelector('button')!;
      control.title = file.path;
      control.classList.toggle('conflict-file-button', file.conflicted);
      control.setAttribute('aria-pressed', String(file.path === active));
      control.addEventListener('click', () => {
        active = file.path;
        selectRow(fileList, control);
        void loadDiff();
        if (file.conflicted && !busy) void openConflict(file.path);
      });
      fileList.append(row);
    }
  }
}

function renderDiff() {
  const view = renderPatch(patch, sideBySide);
  diff.innerHTML = view.html;
  get('diff-stats').innerHTML = '<span class="plus">+' + view.added + '</span> <span class="minus">−' + view.removed + '</span>';
  diff.scrollLeft = 0;
}

async function loadDiff() {
  const revision = ++diffRevision;
  patch = '';
  get('diff-title').textContent = active ?? '差异预览';
  get('diff-title').title = active ?? '';
  get('diff-tools').hidden = true;
  if (!repo || !active) {
    diff.innerHTML = emptyState('暂无差异');
    return;
  }
  if (repo.files.some(file => file.path === active && file.conflicted)) {
    diff.innerHTML = emptyState('点击左侧冲突文件查看两侧版本和合并结果');
    return;
  }
  diff.innerHTML = emptyState('正在读取差异…');
  try {
    const result = await invoke<string>('working_diff', { path: repo.path, file: active });
    if (revision !== diffRevision) return;
    patch = result;
    get('diff-tools').hidden = false;
    renderDiff();
  } catch (error) {
    if (revision === diffRevision) diff.innerHTML = emptyState(String(error));
  }
}

async function loadRepository(path: string, resetSelection = false) {
  const next = await invoke<Repository>('inspect_repository', { path });
  const sameRepo = repo?.path === next.path;
  const changedBranch = sameRepo && repo?.branch !== next.branch;
  const startingMerge = next.operation === 'merge' && (!sameRepo || repo?.operation !== 'merge');
  if (!sameRepo || changedBranch || resetSelection) {
    selected.clear();
    if (!sameRepo) message.value = '';
    active = null;
  }
  if (startingMerge && !message.value.trim()) message.value = next.mergeMessage ?? '';
  repo = next;
  const available = new Set(repo.files.filter(file => !file.conflicted).map(file => file.path));
  for (const file of selected) {
    if (!available.has(file)) selected.delete(file);
  }
  if (!repo.files.some(file => file.path === active)) active = repo.files.find(file => file.conflicted)?.path ?? repo.files[0]?.path ?? null;
  get('repo-path').textContent = repo.path;
  get('repo-path').title = repo.path;
  get('repo-name').textContent = nameOf(repo.path);
  get('branch-name').textContent = repo.branch;
  get('branch-name').title = repo.branch;
  renderFiles();
  sync();
  void loadDiff();
}

const { openBranches, openConflict } = setupRepositoryDialogs({ repository: () => repo, run, loadRepository, notify });

function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

const recentStorageKey = 'recent-repositories';

function recent(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(recentStorageKey) ?? '[]');
    return Array.isArray(data) ? data.filter((path): path is string => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

function renderRecent() {
  const list = get('recent-repositories');
  list.replaceChildren();
  for (const path of recent()) {
    const row = document.createElement('div');
    row.className = 'recent-repository';
    const name = nameOf(path);
    const control = document.createElement('button');
    control.type = 'button';
    control.innerHTML = icon('folder') + '<span class="ellipsis">' + escapeHtml(name) + '</span>';
    control.title = path;
    control.addEventListener('click', () => void run(() => openRepository(path)));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'recent-remove';
    remove.innerHTML = icon('close');
    remove.title = '从最近打开中移除';
    remove.setAttribute('aria-label', '从最近打开中移除 ' + name);
    remove.addEventListener('click', event => {
      event.stopPropagation();
      try {
        localStorage.setItem(recentStorageKey, JSON.stringify(recent().filter(entry => entry !== path)));
      } catch (error) {
        notify('移除最近记录失败。', true, String(error));
        return;
      }
      const neighbor = row.nextElementSibling ?? row.previousElementSibling;
      const focus = neighbor?.querySelector<HTMLButtonElement>('.recent-remove') ?? button('open-repo');
      row.remove();
      focus.focus();
    });

    row.append(control, remove);
    list.append(row);
  }
}

async function openRepository(path: string) {
  menu.open = false;
  await loadRepository(path);
  const current = repo!;
  localStorage.setItem(recentStorageKey, JSON.stringify([current.path, ...recent().filter(path => path !== current.path)].slice(0, 8)));
  renderRecent();
  notify(current.target ? '目标远程 ' + current.target : '已打开 ' + nameOf(current.path));
}

async function commit(pushAfter: boolean) {
  if (!repo) return;
  const path = repo.path;
  const files = [...selected];
  const beforeCommit = message.value;
  const finishMerge = repo.operation === 'merge';
  const hash = await invoke<string>('create_commit', { path, files, message: beforeCommit, finishMerge });
  if (finishMerge) selected.clear();
  else for (const file of files) selected.delete(file);
  if (message.value === beforeCommit) message.value = '';
  const prefix = (finishMerge ? '已完成合并提交 ' : '已提交 ') + hash;
  let result = prefix;
  const errors: string[] = [];
  if (pushAfter) {
    try {
      await invoke('push_commits', { path });
      result += '，已推送';
    } catch (error) {
      const output = String(error);
      result += '。' + pushFailureSummary(output);
      errors.push(output);
    }
  }
  try {
    await loadRepository(path);
  } catch (error) {
    result += /[。！？]$/.test(result) ? '刷新失败。' : '。刷新失败。';
    errors.push('刷新失败：' + String(error));
  }
  notify(result, errors.length > 0, errors.join('\n\n'));
}

const historyList = get('history-list');
const historyFiles = get('history-files');
const historyDiff = get('history-diff');
const historyDetail = get('history-detail');
const historyDialog = dialog('history-dialog');
const historyFullscreen = button('history-fullscreen');
const undoCommitButton = button('undo-commit');
const undoCommitDialog = dialog('undo-commit-dialog');
const undoCommitConfirm = button('confirm-undo-commit');
const undoCommitCancel = button('cancel-undo-commit');
const undoCommitError = get('undo-commit-error');
setupHistoryDivider(get('history-layout'), get('history-divider'));

function setHistoryFullscreen(fullscreen: boolean) {
  historyDialog.classList.toggle('fullscreen', fullscreen);
  historyFullscreen.setAttribute('aria-pressed', String(fullscreen));
  historyFullscreen.innerHTML = icon(fullscreen ? 'minimize' : 'maximize');
  historyFullscreen.title = fullscreen ? '退出全屏（Esc）' : '全屏';
}

historyFullscreen.addEventListener('click', () => setHistoryFullscreen(!historyDialog.classList.contains('fullscreen')));
historyDialog.addEventListener('cancel', event => {
  if (!historyDialog.classList.contains('fullscreen')) return;
  event.preventDefault();
  setHistoryFullscreen(false);
});

function displayDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.valueOf()) ? iso : new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23'
  }).format(date);
}

function refLabel(ref: string): string {
  const type = ref.startsWith('refs/remotes/') ? 'remote' : ref.startsWith('tag: ') ? 'secondary' : '';
  const name = ref.replace(/^HEAD -> refs\/heads\/|^refs\/(?:heads|remotes)\/|^tag: refs\/tags\//, '');
  return '<span class="history-ref ' + type + '" title="' + escapeHtml(name) + '">' + icon('branch')
    + '<span class="ellipsis">' + escapeHtml(name) + '</span></span>';
}

function renderHistory() {
  historyList.replaceChildren();
  const graph = drawGraph(history);
  history.forEach((commit, index) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'history-row';
    control.setAttribute('aria-pressed', String(commit === currentCommit));
    const subject = escapeHtml(commit.message.split('\n')[0] || '无提交信息');
    const refs = commit.refs.map(refLabel).join('');
    control.innerHTML = graph[index] + '<span class="history-row-main"><span class="cluster">'
      + '<span class="history-subject ellipsis" title="' + subject + '">' + subject + '</span>'
      + (refs ? '<span class="cluster history-refs">' + refs + '</span>' : '') + '</span>'
      + '<span class="cluster history-meta"><code class="history-hash">' + commit.hash.slice(0, 8) + '</code>'
      + '<span>' + escapeHtml(commit.author) + '</span>' + (commit.pending || commit.undoCount ? '<span class="history-pending">待推送</span>' : '')
      + '<span class="history-row-date">' + escapeHtml(displayDate(commit.date)) + '</span></span></span>';
    control.addEventListener('click', () => {
      selectRow(historyList, control);
      void showCommit(commit);
    });
    historyList.append(control);
  });
  if (graph[0]) historyList.style.setProperty('--graph-width', (historyList.querySelector('svg')?.getAttribute('width') ?? '52') + 'px');
}

async function showHistoryDiff(commit: Commit, file: string) {
  const revision = ++historyDiffRevision;
  historyDiff.innerHTML = emptyState('正在读取差异…');
  try {
    const result = await invoke<string>('history_diff', { path: repo!.path, hash: commit.hash, file });
    if (revision !== historyDiffRevision) return;
    historyDiff.innerHTML = renderPatch(result, false).html;
    historyDiff.scrollLeft = 0;
  } catch (error) {
    if (revision === historyDiffRevision) historyDiff.innerHTML = emptyState(String(error));
  }
}

async function showCommit(commit: Commit) {
  currentCommit = commit;
  const revision = ++historyRevision;
  historyDiffRevision++;
  const [subject, ...body] = commit.message.split('\n');
  historyDetail.hidden = false;
  get('history-subject').textContent = subject || '无提交信息';
  const hash = get('history-hash');
  hash.textContent = commit.hash.slice(0, 8);
  hash.title = commit.hash;
  get('history-author').textContent = commit.author;
  get('history-date').textContent = displayDate(commit.date);
  const pending = commit.pending || Boolean(commit.undoCount);
  get('history-status').textContent = pending ? '待推送' : '';
  get('history-status').classList.toggle('history-pending', pending);
  undoCommitButton.hidden = !commit.undoCount;
  undoCommitButton.textContent = (commit.undoCount ?? 0) > 1 ? '撤销到此提交…' : '撤销提交…';
  get('history-parents').hidden = commit.parents.length < 2;
  get('history-parents').textContent = '合并的父提交 ' + commit.parents.map(parent => parent.slice(0, 8)).join(' · ');
  const description = body.join('\n').trim();
  get('history-message').textContent = description;
  get('history-message').hidden = !description;
  get('history-files-title').textContent = '正在读取改动文件…';
  historyFiles.replaceChildren();
  historyDiff.replaceChildren();
  historyDetail.scrollTop = 0;
  try {
    const files = await invoke<FileChange[]>('history_files', { path: repo!.path, hash: commit.hash });
    if (revision !== historyRevision) return;
    get('history-files-title').textContent = '改动文件（' + files.length + '）';
    files.forEach((file, index) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'history-file-button';
      control.title = file.path;
      control.setAttribute('aria-pressed', String(index === 0));
      control.innerHTML = icon('file') + '<span class="ellipsis">' + escapeHtml(file.path) + '</span>';
      control.addEventListener('click', () => {
        selectRow(historyFiles, control);
        void showHistoryDiff(commit, file.path);
      });
      historyFiles.append(control);
    });
    if (files[0]) void showHistoryDiff(commit, files[0].path);
  } catch (error) {
    if (revision === historyRevision) {
      get('history-files-title').textContent = '读取改动文件失败';
      historyDiff.innerHTML = emptyState(String(error));
    }
  }
}

undoCommitButton.addEventListener('click', () => {
  if (!repo || !currentCommit?.undoCount) return;
  const { hash, message: commitMessage, undoCount } = currentCommit;
  get('undo-commit-target').textContent = hash.slice(0, 8) + ' · ' + (commitMessage.split('\n')[0] || '无提交信息');
  get('undo-commit-effect').textContent = (undoCount === 1
    ? '撤销当前分支最新的一条提交。'
    : '从当前分支撤销选中的提交和它之后的提交，沿主线共 ' + undoCount + ' 条。')
    + ' 文件内容和暂存状态会保留，远程分支不受影响。';
  undoCommitError.hidden = true;
  undoCommitDialog.showModal();
});

undoCommitDialog.addEventListener('cancel', event => {
  if (undoCommitConfirm.disabled) event.preventDefault();
});

undoCommitConfirm.addEventListener('click', () => {
  const head = history.find(commit => commit.undoCount === 1);
  const commit = currentCommit;
  if (!repo || !head || !commit?.undoCount) return;
  const { path, branch } = repo;
  const count = commit.undoCount;
  void run(async () => {
    undoCommitConfirm.disabled = undoCommitCancel.disabled = true;
    undoCommitError.hidden = true;
    try {
      await invoke('undo_commits', { path, branch, head: head.hash, hash: commit.hash, count });
    } catch (error) {
      undoCommitError.textContent = String(error);
      undoCommitError.hidden = false;
      return;
    } finally {
      undoCommitConfirm.disabled = undoCommitCancel.disabled = false;
    }
    undoCommitDialog.close();
    historyDialog.close();
    if (count === 1 && !message.value.trim()) message.value = commit.message;
    const result = '已撤销 ' + count + ' 条本地提交，改动仍可重新提交。';
    try {
      await loadRepository(path, true);
      notify(result);
    } catch (error) {
      notify(result + '刷新失败。', true, String(error));
    }
  });
});

async function loadHistory(fromStart: boolean) {
  if (!repo) return;
  const revision = ++historyLoadRevision;
  const more = button('more-history');
  more.disabled = true;
  if (fromStart) {
    history = [];
    currentCommit = null;
    historyRevision++;
    historyDiffRevision++;
    historyDetail.hidden = true;
    more.hidden = true;
    get('history-branch').textContent = repo.branch;
    historyList.innerHTML = emptyState('正在读取提交历史…');
    historyDialog.showModal();
  }
  try {
    const entries = await invoke<Commit[]>('commit_history', { path: repo.path, skip: history.length });
    if (revision !== historyLoadRevision) return;
    const offset = historyList.scrollTop;
    history.push(...entries);
    if (fromStart) currentCommit = history[0] ?? null;
    renderHistory();
    historyList.scrollTop = fromStart ? 0 : offset;
    if (fromStart && currentCommit) void showCommit(currentCommit);
    if (!history.length) historyList.innerHTML = emptyState('暂无提交记录');
    more.hidden = entries.length < 100;
  } catch (error) {
    if (revision !== historyLoadRevision) return;
    if (fromStart) historyList.innerHTML = emptyState(String(error));
    else {
      const failure = document.createElement('p');
      failure.className = 'history-meta';
      failure.textContent = String(error);
      historyList.append(failure);
    }
  } finally {
    if (revision === historyLoadRevision) more.disabled = false;
  }
}

const settingsDialog = dialog('settings-dialog');
const settingsForm = get<HTMLFormElement>('settings-form');
const aiRules = get<HTMLTextAreaElement>('api-rules');
const apiKey = input('api-key');
const apiKeyToggle = button('toggle-api-key');
const apiModel = input('api-model');
const apiModelToggle = button('toggle-api-models');
const apiModelOptions = get('api-model-options');
const modelFetchFeedback = get('model-fetch-feedback');
const fetchModelsButton = button('fetch-api-models');
let availableModels: string[] = [];

function setApiKeyVisibility(visible: boolean) {
  apiKey.type = visible ? 'text' : 'password';
  apiKeyToggle.setAttribute('aria-pressed', String(visible));
  apiKeyToggle.setAttribute('aria-label', visible ? '隐藏 API Key' : '显示 API Key');
  apiKeyToggle.title = visible ? '隐藏 API Key' : '显示 API Key';
  const iconNode = apiKeyToggle.querySelector<HTMLElement>('[data-icon]');
  if (iconNode) {
    iconNode.dataset.icon = visible ? 'eye-off' : 'eye';
    iconNode.innerHTML = icon(iconNode.dataset.icon);
  }
}

function setModelOptionsOpen(open: boolean) {
  const visible = open && availableModels.length > 0;
  apiModelOptions.hidden = !visible;
  apiModelToggle.setAttribute('aria-expanded', String(visible));
  apiModel.setAttribute('aria-expanded', String(visible));
}

function renderModelOptions() {
  apiModelOptions.replaceChildren();
  const current = apiModel.value.trim();
  for (const model of availableModels) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'model-option';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(model === current));
    option.textContent = model;
    option.addEventListener('click', () => {
      apiModel.value = model;
      apiModel.focus();
      setModelOptionsOpen(false);
    });
    apiModelOptions.append(option);
  }
}

function resetModelPicker() {
  availableModels = [];
  apiModelOptions.replaceChildren();
  setModelOptionsOpen(false);
  modelFetchFeedback.textContent = '从当前接口读取可选模型';
  modelFetchFeedback.removeAttribute('data-error');
}

function applySettings(settings: AiSettings) {
  input('api-url').value = settings.baseUrl;
  apiModel.value = settings.model;
  input('api-tokens').valueAsNumber = settings.maxTokens;
  input('api-diff-limit').valueAsNumber = settings.maxDiffChars;
  input('api-timeout').valueAsNumber = settings.timeoutSeconds;
  aiRules.value = settings.rules;
  apiKey.value = settings.apiKey;
  setApiKeyVisibility(false);
  apiKey.placeholder = settings.hasApiKey ? '已保存，留空继续使用' : '输入 API Key';
  resetModelPicker();
  get('model-label').textContent = settings.model;
}

const settingsFeedback = document.createElement('p');
settingsFeedback.setAttribute('role', 'alert');
settingsFeedback.hidden = true;
settingsForm.querySelector('.fields')?.append(settingsFeedback);

apiKeyToggle.addEventListener('click', () => setApiKeyVisibility(apiKey.type === 'password'));
apiModelToggle.addEventListener('click', () => {
  if (!availableModels.length) {
    modelFetchFeedback.textContent = '请先点击“获取模型”读取当前接口的模型列表';
    modelFetchFeedback.removeAttribute('data-error');
    return;
  }
  renderModelOptions();
  setModelOptionsOpen(apiModelOptions.hidden);
});
apiModel.addEventListener('keydown', event => {
  if (event.key !== 'ArrowDown' || !availableModels.length) return;
  event.preventDefault();
  renderModelOptions();
  setModelOptionsOpen(true);
});
document.addEventListener('click', event => {
  if (apiModelOptions.hidden) return;
  const target = event.target as Node;
  if (apiModelOptions.contains(target) || apiModel.contains(target) || apiModelToggle.contains(target)) return;
  setModelOptionsOpen(false);
});

fetchModelsButton.addEventListener('click', async () => {
  const url = input('api-url');
  if (!url.reportValidity()) return;
  fetchModelsButton.disabled = true;
  modelFetchFeedback.textContent = '正在读取模型列表…';
  modelFetchFeedback.removeAttribute('data-error');
  try {
    availableModels = await invoke<string[]>('fetch_ai_models', {
      baseUrl: url.value.trim(),
      apiKey: apiKey.value.trim() || null
    });
    renderModelOptions();
    modelFetchFeedback.textContent = '已获取 ' + availableModels.length + ' 个模型，点击箭头或输入框右侧选择';
    setModelOptionsOpen(true);
  } catch (error) {
    availableModels = [];
    setModelOptionsOpen(false);
    modelFetchFeedback.textContent = String(error);
    modelFetchFeedback.dataset.error = 'true';
  } finally {
    fetchModelsButton.disabled = false;
  }
});

settingsForm.addEventListener('submit', async event => {
  event.preventDefault();
  const save = settingsForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  save.disabled = true;
  settingsFeedback.hidden = true;
  try {
    const settings = await invoke<AiSettings>('save_ai_settings', {
      settings: {
        baseUrl: input('api-url').value, model: input('api-model').value, rules: aiRules.value,
        maxTokens: input('api-tokens').valueAsNumber, maxDiffChars: input('api-diff-limit').valueAsNumber,
        timeoutSeconds: input('api-timeout').valueAsNumber
      },
      apiKey: apiKey.value || null
    });
    applySettings(settings);
    settingsDialog.close();
    notify('已保存 AI 设置');
  } catch (error) {
    settingsFeedback.textContent = String(error);
    settingsFeedback.hidden = false;
  } finally {
    save.disabled = false;
  }
});

button('settings').addEventListener('click', () => void run(async () => {
  applySettings(await invoke<AiSettings>('read_ai_settings'));
  settingsFeedback.hidden = true;
  settingsDialog.showModal();
}));
settingsDialog.addEventListener('close', () => {
  apiKey.value = '';
  setApiKeyVisibility(false);
  setModelOptionsOpen(false);
});
button('generate').addEventListener('click', () => void run(async () => {
  if (!repo) return;
  const before = message.value;
  notify('正在生成提交信息…');
  const result = await invoke<string>('generate_commit_message', { path: repo.path, files: [...selected] });
  if (message.value === before) message.value = result;
  else message.value += '\n\n' + result;
  notify('已生成提交信息，可继续编辑');
  message.focus();
}));
button('open-repo').addEventListener('click', () => void run(async () => {
  menu.open = false;
  const path = await open({ directory: true, multiple: false, title: '选择 Git 仓库目录' });
  if (typeof path === 'string') await openRepository(path);
}));
button('refresh').addEventListener('click', () => void run(async () => {
  if (repo) await loadRepository(repo.path);
  notify('已刷新变更');
}));
button('pull').addEventListener('click', () => void run(async () => {
  if (!repo) return;
  const path = repo.path;
  notify('正在拉取远程更新…');
  const result = await invoke<PullResult>('pull_commits', { path });
  try {
    await loadRepository(path);
  } catch (error) {
    notify('拉取操作已结束，但刷新失败。', true, String(error));
    return;
  }
  if (result.conflicts) notify('拉取产生冲突。请点击冲突文件，逐行处理后完成合并提交。');
  else notify(result.changed ? '已拉取当前分支的远程更新' : '当前分支已是最新');
}));
button('push').addEventListener('click', () => void run(async () => {
  if (!repo) return;
  const path = repo.path;
  try {
    await invoke('push_commits', { path });
  } catch (error) {
    const output = String(error);
    notify(pushFailureSummary(output), true, output);
    return;
  }
  try {
    await loadRepository(path);
    notify('已推送至 ' + (repo?.target ?? '远程仓库'));
  } catch (error) {
    notify('已推送，刷新失败。', true, String(error));
  }
}));
button('commit').addEventListener('click', () => void run(() => commit(false)));
button('commit-push').addEventListener('click', () => void run(() => commit(true)));
button('open-branches').addEventListener('click', () => void openBranches());
button('open-history').addEventListener('click', () => void loadHistory(true));
button('more-history').addEventListener('click', () => void loadHistory(false));
historyDialog.addEventListener('close', () => {
  setHistoryFullscreen(false);
  historyRevision++;
  historyDiffRevision++;
  historyLoadRevision++;
});
for (const [id, split] of [['unified', false], ['side-by-side', true]] as const) {
  button(id).addEventListener('click', () => {
    sideBySide = split;
    button('unified').setAttribute('aria-pressed', String(!split));
    button('side-by-side').setAttribute('aria-pressed', String(split));
    renderDiff();
  });
}
allFiles.addEventListener('change', () => {
  selected.clear();
  if (allFiles.checked) repo?.files.forEach(file => { if (!file.conflicted) selected.add(file.path); });
  renderFiles();
  sync();
});
message.addEventListener('input', sync);
document.querySelectorAll<HTMLElement>('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon!); });
document.querySelectorAll<HTMLButtonElement>('[data-close]').forEach(control => {
  control.addEventListener('click', () => dialog(control.dataset.close!).close());
});
document.addEventListener('click', event => {
  if (!menu.contains(event.target as Node)) menu.open = false;
});
menu.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  menu.open = false;
  menu.querySelector('summary')?.focus();
});
sync();
renderFiles();
void loadDiff();
if (isTauri()) {
  renderRecent();
  void invoke<AiSettings>('read_ai_settings').then(settings => { get('model-label').textContent = settings.model; }).catch(() => {});
} else {
  notify('请从 Git Center 桌面应用打开本地仓库');
}
