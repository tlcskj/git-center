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

interface Hunk {
  header: string;
  lines: Line[];
}

function hunkHeader(header: string) {
  return '<div class="cluster hunk-head"><span>' + escapeHtml(header) + '</span></div>';
}

function split(hunks: Hunk[]): string {
  let left = '';
  let right = '';
  const blank = '<span class="cell blank"></span>';
  const deleted: Line[] = [];
  const added: Line[] = [];
  const flush = () => {
    for (let index = 0; index < Math.max(deleted.length, added.length); index++) {
      left += deleted[index] ? cell(deleted[index], 'before') : blank;
      right += added[index] ? cell(added[index], 'after') : blank;
    }
    deleted.length = 0;
    added.length = 0;
  };
  for (const hunk of hunks) {
    const header = hunkHeader(hunk.header);
    left += header;
    right += header;
    for (const line of hunk.lines) {
      if (line.sign === '-') deleted.push(line);
      else if (line.sign === '+') added.push(line);
      else {
        flush();
        left += cell(line, 'before');
        right += cell(line, 'after');
      }
    }
    flush();
  }
  const pane = (label: string, rows: string) => '<div class="split-pane">'
    + '<div class="split-label">' + label + '</div>'
    + '<div class="split-scroll" tabindex="0" aria-label="' + label + '代码">'
    + '<div class="code-block">' + rows + '</div></div></div>';
  return '<div class="split-diff">' + pane('修改前', left) + pane('修改后', right) + '</div>';
}

export function syncSplitScroll(container: HTMLElement) {
  const [left, right] = container.querySelectorAll<HTMLElement>('.split-scroll');
  if (!left || !right) return;

  // Give both panes the same column range even for a one-sided addition or deletion.
  const blocks = container.querySelectorAll<HTMLElement>('.code-block');
  const width = Math.max(blocks[0].scrollWidth, blocks[1].scrollWidth);
  for (const block of blocks) block.style.minWidth = 'max(100%, ' + width + 'px)';

  function follow(source: HTMLElement, target: HTMLElement) {
    source.addEventListener('scroll', () => {
      if (target.scrollLeft !== source.scrollLeft) target.scrollLeft = source.scrollLeft;
      if (target.scrollTop !== source.scrollTop) target.scrollTop = source.scrollTop;
    });
  }
  follow(left, right);
  follow(right, left);
}

export function renderPatch(patch: string, sideBySide: boolean) {
  const hunks: Hunk[] = [];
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
  if (sideBySide) return { html: split(hunks), added, removed };
  const markup = hunks.map(hunk => hunkHeader(hunk.header)
    + hunk.lines.map(line => '<div class="code-line ' + color(line) + '">'
      + number(line.before) + number(line.after) + content(line) + '</div>').join('')).join('');
  return { html: '<div class="code-block">' + markup + '</div>', added, removed };
}
