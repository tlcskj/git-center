export interface FileChange {
  path: string;
  status: string;
  untracked: boolean;
  conflicted: boolean;
}

export function escapeHtml(value: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, character => entities[character]);
}

export function icon(name: string): string {
  return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}

export function emptyState(label: string): string {
  return '<div class="empty">' + icon('file') + '<span>' + escapeHtml(label) + '</span></div>';
}

interface Line {
  sign: string;
  text: string;
  before: number | '';
  after: number | '';
}

function cell(line: Line, side: 'before' | 'after'): string {
  return '<span class="cell ' + color(line) + '">' + number(line[side]) + content(line) + '</span>';
}

function color(line: Line): string {
  return line.sign === '+' ? 'added' : line.sign === '-' ? 'removed' : '';
}

function number(value: Line['before']): string {
  return '<span class="number">' + value + '</span>';
}

function content(line: Line): string {
  return '<span class="sign">' + line.sign + '</span><span class="code">' + escapeHtml(line.text) + '</span>';
}

function split(lines: Line[]): string {
  let html = '';
  let deleted: Line[] = [];
  let added: Line[] = [];
  const row = (before?: Line, after?: Line) => '<div class="split-row">'
    + (before ? cell(before, 'before') : '<span class="cell blank"></span>')
    + (after ? cell(after, 'after') : '<span class="cell blank"></span>') + '</div>';
  const flush = () => {
    for (let index = 0; index < Math.max(deleted.length, added.length); index++) {
      html += row(deleted[index], added[index]);
    }
    deleted = [];
    added = [];
  };
  for (const line of lines) {
    if (line.sign === '-') deleted.push(line);
    else if (line.sign === '+') added.push(line);
    else {
      flush();
      html += row(line, line);
    }
  }
  flush();
  return html;
}

export function renderPatch(patch: string, sideBySide: boolean) {
  const hunks: { header: string; lines: Line[] }[] = [];
  let before = 0;
  let after = 0;
  let added = 0;
  let removed = 0;
  let isBinary = false;
  for (const text of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      before = Number(header[1]);
      after = Number(header[2]);
      hunks.push({ header: text, lines: [] });
    } else if (text.startsWith('Binary files ')) {
      isBinary = true;
    } else if (hunks.length && /^[ +\-\\]/.test(text)) {
      const sign = text[0];
      if (sign === '+') added++;
      if (sign === '-') removed++;
      hunks[hunks.length - 1].lines.push({
        sign, text: text.slice(1), before: '+\\'.includes(sign) ? '' : before++,
        after: '-\\'.includes(sign) ? '' : after++
      });
    }
  }
  if (!hunks.length) {
    const html = isBinary ? emptyState('二进制文件') : patch.trim()
      ? '<pre class="patch-metadata">' + escapeHtml(patch.trimEnd()) + '</pre>' : emptyState('没有可预览的差异');
    return { html, added, removed };
  }
  const labels = sideBySide ? '<div class="split-row"><span class="split-label">修改前</span><span class="split-label">修改后</span></div>' : '';
  const markup = hunks.map(hunk => '<div class="cluster hunk-head"><span>' + escapeHtml(hunk.header) + '</span></div>'
    + (sideBySide ? split(hunk.lines) : hunk.lines.map(line => '<div class="code-line ' + color(line) + '">'
      + number(line.before) + number(line.after) + content(line) + '</div>').join(''))).join('');
  return { html: '<div class="code-block">' + labels + markup + '</div>', added, removed };
}
