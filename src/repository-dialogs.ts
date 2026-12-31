import { invoke } from '@tauri-apps/api/core';
import { icon, type FileChange } from './diff';
import { readMergeSections, reviewMergeSections, setupMergeEditor } from './merge-editor';

interface Branch {
  name: string;
  reference: string;
  current: boolean;
  remoteName: string | null;
  remoteDefault: boolean;
}

interface Version {
  kind: 'text' | 'binary' | 'large' | 'special' | 'deleted';
  text: string | null;
}

interface Conflict {
  ours: Version;
  theirs: Version;
  working: Version;
  revision: string;
  canResolve: boolean;
  markerSize: number;
}

interface RepositoryState {
  path: string;
  branch: string;
  operation: string | null;
  files: FileChange[];
}

interface Actions {
  repository(): RepositoryState | null;
  run(action: () => Promise<void>): Promise<void>;
  loadRepository(path: string, resetSelection?: boolean): Promise<void>;
  notify(text: string, error?: boolean): void;
}

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function feedback(element: HTMLElement, text: string, error = false) {
  element.textContent = text;
  element.classList.toggle('dialog-error', error);
  element.hidden = text.length === 0;
}

const versionLabels: Record<Version['kind'], string> = {
  text: '', binary: '二进制文件或非 UTF-8 文本', large: '文件超过 1 MiB',
  special: '符号链接、子模块或其他特殊文件', deleted: '此版本没有该文件'
};

export function setupRepositoryDialogs(actions: Actions) {
  const branchDialog = get<HTMLDialogElement>('branch-dialog');
  const search = get<HTMLInputElement>('branch-search');
  const tree = get('branch-options');
  const branchFeedback = get('branch-feedback');
  const branchErrorDetails = get<HTMLDetailsElement>('branch-error-details');
  const branchErrorOutput = get('branch-error-output');
  const switchButton = get<HTMLButtonElement>('switch-branch');
  const mergeButton = get<HTMLButtonElement>('merge-branch');
  let branches: Branch[] = [];
  let selectedBranch: Branch | undefined;
  let branchRequest = 0;
  let changingBranch = false;

  function branchStatus(text: string, error = false, output = '') {
    feedback(branchFeedback, text, error);
    branchErrorDetails.open = false;
    branchErrorDetails.hidden = !output;
    branchErrorOutput.textContent = output;
  }

  function syncBranchButtons() {
    const repo = actions.repository();
    const blocked = changingBranch || !selectedBranch || selectedBranch.current || Boolean(repo?.operation);
    switchButton.disabled = blocked;
    mergeButton.disabled = blocked || Boolean(repo?.files.length) || repo?.branch === '分离 HEAD';
    search.disabled = changingBranch;
    tree.inert = changingBranch;
    branchDialog.querySelector<HTMLButtonElement>('[data-close]')!.disabled = changingBranch;
  }

  function selectionChanged() {
    const repo = actions.repository();
    branchStatus(repo?.operation
      ? '请完成当前 Git 操作后再切换或合并分支。' : repo?.files.length
        ? '工作区有改动。Git 会阻止覆盖现有文件的切换。合并前请先处理这些改动。'
        : selectedBranch && !selectedBranch.current ? '已选择 ' + selectedBranch.name : '');
    syncBranchButtons();
  }

  function branchGroup(label: string, folder = false) {
    const group = document.createElement('details');
    group.className = 'branch-group';
    group.open = true;
    const summary = document.createElement('summary');
    summary.innerHTML = '<span class="branch-chevron">' + icon('chevron') + '</span>' + (folder ? icon('folder') : '');
    const name = document.createElement('span');
    name.className = 'ellipsis';
    name.textContent = label;
    summary.append(name);
    group.append(summary);
    const contents = document.createElement('div');
    contents.className = 'branch-group-contents';
    group.append(contents);
    return { group, contents };
  }

  function branchRow(branch: Branch) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'branch-row';
    row.classList.toggle('branch-default', branch.remoteDefault);
    row.title = branch.name;
    row.setAttribute('aria-pressed', String(selectedBranch === branch));
    if (branch.current) row.setAttribute('aria-current', 'true');
    row.innerHTML = '<span class="branch-row-icon">' + icon(branch.remoteDefault ? 'star' : 'branch') + '</span>';
    const name = document.createElement('span');
    name.className = 'branch-row-name ellipsis';
    name.textContent = branch.remoteName === null ? branch.name : branch.name.slice(branch.remoteName.length + 1);
    row.append(name);
    if (branch.current || branch.remoteDefault) {
      const marker = document.createElement('span');
      marker.className = 'branch-marker';
      marker.textContent = branch.current ? '当前' : '默认';
      row.append(marker);
    }
    row.addEventListener('click', () => {
      tree.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      row.setAttribute('aria-pressed', 'true');
      selectedBranch = branch;
      selectionChanged();
    });
    return row;
  }

  function filterBranches() {
    const query = search.value.trim().toLowerCase();
    const matches = branches.filter(branch => branch.name.toLowerCase().includes(query));
    if (selectedBranch && !matches.includes(selectedBranch)) selectedBranch = undefined;
    tree.replaceChildren();
    tree.hidden = matches.length === 0;
    const local = branchGroup('本地');
    const remote = branchGroup('远程');
    const folders = new Map<string, HTMLElement>();
    for (const branch of matches) {
      if (branch.remoteName === null) {
        local.contents.append(branchRow(branch));
      } else {
        let contents = folders.get(branch.remoteName);
        if (!contents) {
          const folder = branchGroup(branch.remoteName, true);
          remote.contents.append(folder.group);
          contents = folder.contents;
          folders.set(branch.remoteName, contents);
        }
        contents.append(branchRow(branch));
      }
    }
    if (local.contents.childElementCount) tree.append(local.group);
    if (remote.contents.childElementCount) tree.append(remote.group);
    selectionChanged();
    if (!matches.length) branchStatus(query ? '没有匹配的分支。' : '此仓库暂无分支。');
  }

  async function openBranches() {
    const repo = actions.repository();
    if (!repo || branchDialog.open) return;
    const request = ++branchRequest;
    branches = [];
    selectedBranch = undefined;
    search.value = '';
    tree.replaceChildren();
    tree.hidden = true;
    branchStatus('正在读取分支…');
    syncBranchButtons();
    branchDialog.showModal();
    try {
      const result = await invoke<Branch[]>('list_branches', { path: repo.path });
      if (request !== branchRequest || !branchDialog.open) return;
      branches = result;
      filterBranches();
    } catch (error) {
      if (request === branchRequest && branchDialog.open) branchStatus(String(error), true);
    }
  }

  function changeBranch(merge: boolean) {
    if ((merge ? mergeButton : switchButton).disabled) return;
    const repo = actions.repository();
    const branch = selectedBranch;
    if (!repo || !branch) return;
    void actions.run(async () => {
      changingBranch = true;
      syncBranchButtons();
      branchStatus(merge ? '正在合并…' : '正在切换…');
      try {
        const args = { path: repo.path, reference: branch.reference };
        const cleanMerge = merge ? await invoke<boolean>('merge_branch', args) : await invoke('switch_branch', args).then(() => true);
        branchDialog.close();
        const result = merge ? (cleanMerge ? '已合入 ' + branch.name : '合并遇到冲突。请选择左侧冲突文件。') : '已切换到 ' + branch.name;
        try {
          await actions.loadRepository(repo.path, true);
          actions.notify(result);
        } catch (error) {
          actions.notify(result + ' 刷新失败。' + String(error), true);
        }
      } catch (error) {
        const output = String(error);
        const overwritesChanges = !merge && /Your local changes to [^\r\n]+ would be overwritten by (?:checkout|switch):/i.test(output);
        if (overwritesChanges) {
          branchStatus('切换已取消。目标分支会覆盖本地改动。请先提交相关改动，或在仓库中用 git stash 暂存，再重新切换。', true, output);
        } else {
          branchStatus(output, true);
        }
      } finally {
        changingBranch = false;
        syncBranchButtons();
      }
    });
  }

  search.addEventListener('input', filterBranches);
  switchButton.addEventListener('click', () => changeBranch(false));
  mergeButton.addEventListener('click', () => changeBranch(true));
  branchDialog.addEventListener('cancel', event => { if (changingBranch) event.preventDefault(); });

  const conflictDialog = get<HTMLDialogElement>('conflict-dialog');
  const editor = get<HTMLTextAreaElement>('conflict-result');
  const panes = get('conflict-panes');
  const conflictFeedback = get('conflict-feedback');
  const ours = get<HTMLButtonElement>('accept-ours');
  const theirs = get<HTMLButtonElement>('accept-theirs');
  const save = get<HTMLButtonElement>('save-conflict');
  const reload = get<HTMLButtonElement>('reload-conflict');
  const fullscreen = get<HTMLButtonElement>('conflict-fullscreen');
  const mergeRoot = get('merge-editor');
  const editFile = get<HTMLButtonElement>('merge-edit-file');
  const previousBlock = get<HTMLButtonElement>('merge-prev');
  const nextBlock = get<HTMLButtonElement>('merge-next');
  const mergeEditor = setupMergeEditor(get('merge-bands'), get('merge-remaining'), edited => {
    if (edited) choice = 'manual';
    syncConflictButtons();
  });
  let file = '';
  let conflict: Conflict | null = null;
  let choice: 'ours' | 'theirs' | 'manual' = 'manual';
  let conflictRequest = 0;
  let readingConflict = false;
  let savingConflict = false;
  let structured = false;

  function setFullscreen(enabled: boolean) {
    conflictDialog.classList.toggle('fullscreen', enabled);
    fullscreen.setAttribute('aria-pressed', String(enabled));
    fullscreen.innerHTML = icon(enabled ? 'minimize' : 'maximize');
    fullscreen.title = enabled ? '退出全屏（Esc）' : '全屏';
  }

  fullscreen.addEventListener('click', () => setFullscreen(!conflictDialog.classList.contains('fullscreen')));
  conflictDialog.addEventListener('close', () => setFullscreen(false));
  previousBlock.addEventListener('click', () => mergeEditor.navigate(-1));
  nextBlock.addEventListener('click', () => mergeEditor.navigate(1));

  function syncConflictButtons() {
    const ready = Boolean(conflict?.canResolve) && !savingConflict;
    const editable = ready && conflict?.working.kind === 'text' && (choice === 'manual' || conflict[choice].kind === 'text');
    editor.readOnly = !editable;
    mergeRoot.inert = !ready;
    previousBlock.disabled = nextBlock.disabled = !ready || !mergeEditor.hasBlocks();
    editFile.disabled = !ready || !mergeEditor.ready();
    ours.disabled = theirs.disabled = !ready;
    ours.setAttribute('aria-pressed', String(choice === 'ours'));
    theirs.setAttribute('aria-pressed', String(choice === 'theirs'));
    save.disabled = !ready || (choice === 'manual' && (!editable || (structured && !mergeEditor.ready())));
    reload.disabled = savingConflict || readingConflict;
    conflictDialog.querySelector<HTMLButtonElement>('[data-close]')!.disabled = savingConflict;
  }

  function showVersion(target: HTMLTextAreaElement, version: Version) {
    target.value = version.text ?? versionLabels[version.kind];
    target.scrollTop = target.scrollLeft = 0;
  }

  function showLineEditor(sections: ReturnType<typeof reviewMergeSections>) {
    structured = true;
    panes.hidden = true;
    mergeRoot.hidden = false;
    mergeEditor.load(sections);
  }

  function canReview(result: Conflict) {
    return result.canResolve && result.working.kind === 'text'
      && [result.ours, result.theirs].every(side => side.kind === 'text' || side.kind === 'deleted');
  }

  async function loadConflict(path: string) {
    const request = ++conflictRequest;
    conflict = null;
    choice = 'manual';
    readingConflict = true;
    structured = false;
    mergeRoot.hidden = true;
    panes.hidden = true;
    feedback(conflictFeedback, '正在读取冲突文件…');
    syncConflictButtons();
    try {
      const result = await invoke<Conflict>('read_conflict', { path, file });
      if (request !== conflictRequest || !conflictDialog.open) return;
      conflict = result;
      showVersion(get<HTMLTextAreaElement>('conflict-ours'), result.ours);
      showVersion(get<HTMLTextAreaElement>('conflict-theirs'), result.theirs);
      showVersion(editor, result.working);
      const sections = result.canResolve && result.working.kind === 'text' ? readMergeSections(editor.value, result.markerSize) : null;
      if (sections) showLineEditor(sections);
      else if (canReview(result)) showLineEditor(reviewMergeSections(result.ours.text, result.theirs.text, editor.value));
      feedback(conflictFeedback, !result.canResolve ? '子模块或目录冲突需要通过 Git 处理。'
        : structured ? ''
          : result.working.kind === 'text' ? '可直接编辑合并结果，也可采用其中一侧。核对后点「保存并暂存」。'
          : '请选择一侧并保存。若该侧没有此文件，保存后会暂存删除。');
      panes.hidden = structured;
    } catch (error) {
      if (request === conflictRequest && conflictDialog.open) feedback(conflictFeedback, String(error), true);
    } finally {
      if (request === conflictRequest) {
        readingConflict = false;
        syncConflictButtons();
      }
    }
  }

  async function openConflict(path: string) {
    const repo = actions.repository();
    if (!repo || conflictDialog.open) return;
    file = path;
    const branchNames = !repo.operation || repo.operation === 'merge';
    get('conflict-path').textContent = path;
    get('conflict-ours-title').textContent = branchNames ? '当前分支' : '当前侧（ours）';
    get('conflict-theirs-title').textContent = branchNames ? '合入分支' : '合入侧（theirs）';
    get('merge-ours-title').textContent = branchNames ? '当前分支 · ' + repo.branch : '当前侧（ours）';
    get('merge-theirs-title').textContent = branchNames ? '合入分支' : '合入侧（theirs）';
    ours.textContent = branchNames ? '采用当前分支' : '采用当前侧';
    theirs.textContent = branchNames ? '采用合入分支' : '采用合入侧';
    conflictDialog.showModal();
    await loadConflict(repo.path);
  }

  function choose(side: 'ours' | 'theirs') {
    if (!conflict) return;
    choice = side;
    const version = conflict[side];
    showVersion(editor, version);
    if (version.kind === 'text' && canReview(conflict)) {
      showLineEditor(reviewMergeSections(conflict.ours.text, conflict.theirs.text, editor.value));
    } else {
      structured = false;
      mergeRoot.hidden = true;
      panes.hidden = false;
    }
    feedback(conflictFeedback, version.kind === 'deleted' ? '保存后将删除此文件并暂存。' : '已选用此版本。核对后点「保存并暂存」。');
    syncConflictButtons();
  }

  ours.addEventListener('click', () => choose('ours'));
  theirs.addEventListener('click', () => choose('theirs'));
  editFile.addEventListener('click', () => {
    if (!structured || !mergeEditor.ready()) return;
    editor.value = mergeEditor.value();
    structured = false;
    mergeRoot.hidden = true;
    panes.hidden = false;
    feedback(conflictFeedback, '可继续编辑完整的合并结果。核对后点「保存并暂存」。');
    syncConflictButtons();
    editor.focus();
  });
  editor.addEventListener('input', () => { choice = 'manual'; syncConflictButtons(); });
  reload.addEventListener('click', () => {
    const repo = actions.repository();
    if (repo) void loadConflict(repo.path);
  });
  save.addEventListener('click', () => {
    const repo = actions.repository();
    if (!repo || !conflict || save.disabled) return;
    const args = { path: repo.path, file, revision: conflict.revision,
      resolution: choice === 'manual' ? { choice, text: structured ? mergeEditor.value() : editor.value } : { choice } };
    void actions.run(async () => {
      savingConflict = true;
      syncConflictButtons();
      try {
        await invoke('resolve_conflict', args);
        conflictDialog.close();
        try {
          await actions.loadRepository(repo.path);
          actions.notify('已暂存冲突解决结果 · ' + args.file);
        } catch (error) {
          actions.notify('冲突结果已暂存。刷新失败。' + String(error), true);
        }
      } catch (error) {
        feedback(conflictFeedback, String(error), true);
      } finally {
        savingConflict = false;
        syncConflictButtons();
      }
    });
  });
  conflictDialog.addEventListener('cancel', event => {
    if (savingConflict || conflictDialog.classList.contains('fullscreen')) {
      event.preventDefault();
      if (!savingConflict) setFullscreen(false);
    }
  });

  return { openBranches, openConflict };
}
