import { icon } from './diff';

interface ResultLine { text: string; sources?: string[] }
type Side = 'ours' | 'theirs';
const otherSide: Record<Side, Side> = { ours: 'theirs', theirs: 'ours' };

interface SourceGroup {
  pane: HTMLElement;
  rows: HTMLElement[];
  take: HTMLButtonElement;
  ignore: HTMLButtonElement;
  label: string;
}

interface ConflictBlock {
  ours: string[];
  theirs: string[];
  result: ResultLine[];
  resolved: boolean;
  review?: boolean;
}
type Section = { context: string[]; shared?: boolean } | ConflictBlock;

export function readMergeSections(text: string, markerSize = 7): Section[] | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sections: Section[] = [];
  const opening = '<'.repeat(markerSize);
  const separator = '='.repeat(markerSize);
  const baseMarker = '|'.repeat(markerSize);
  const endMarker = '>'.repeat(markerSize);
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== opening && !lines[i].startsWith(opening + ' ')) continue;
    let base = -1;
    let split = -1;
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (split === -1 && (lines[j] === baseMarker || lines[j].startsWith(baseMarker + ' '))) base = j;
      if (split === -1 && lines[j] === separator) split = j;
      if (split !== -1 && (lines[j] === endMarker || lines[j].startsWith(endMarker + ' '))) {
        end = j;
        break;
      }
    }
    if (end === -1) return null;
    if (i > start) sections.push({ context: lines.slice(start, i) });
    sections.push({ ours: lines.slice(i + 1, base === -1 ? split : base), theirs: lines.slice(split + 1, end), result: [], resolved: false });
    start = end + 1;
    i = end;
  }
  if (!sections.length) return null;
  if (start < lines.length) sections.push({ context: lines.slice(start) });
  return sections;
}

export function reviewMergeSections(oursText: string | null, theirsText: string | null, workingText: string): Section[] {
  const lines = (text: string | null) => text === null ? [] : text.replace(/\r\n?/g, '\n').split('\n');
  const ours = lines(oursText);
  const theirs = lines(theirsText);
  const working = lines(workingText);
  let start = 0;
  let end = 0;
  const length = Math.min(ours.length, theirs.length, working.length);
  while (start < length && ours[start] === working[start] && theirs[start] === working[start]) start++;
  while (start + end < length && ours[ours.length - end - 1] === working[working.length - end - 1]
    && theirs[theirs.length - end - 1] === working[working.length - end - 1]) end++;

  const middle = (version: string[]) => version.slice(start, version.length - end);
  const block: ConflictBlock = { ours: middle(ours), theirs: middle(theirs),
    result: middle(working).map(text => ({ text })), resolved: true, review: true };
  for (const [side, source] of [['ours', block.ours], ['theirs', block.theirs]] as const) {
    const byText = new Map<string, number[]>();
    for (let index = source.length - 1; index >= 0; index--) {
      const positions = byText.get(source[index]) ?? [];
      positions.push(index);
      byText.set(source[index], positions);
    }
    for (const line of block.result) {
      const index = byText.get(line.text)?.pop();
      if (index !== undefined) (line.sources ??= []).push(side + ':' + index);
    }
  }
  return [{ context: working.slice(0, start), shared: true }, block, { context: working.slice(working.length - end), shared: true }];
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function lineAction(label: string, symbol: string) {
  const button = element('button', 'merge-line-action');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.innerHTML = icon(symbol);
  return button;
}

function sourceCode(text: string, other: string | undefined) {
  const code = element('code', 'merge-source-text');
  if (other === undefined || other === text) {
    code.textContent = text;
    return code;
  }
  const left = Array.from(text);
  const right = Array.from(other);
  const length = Math.min(left.length, right.length);
  let start = 0;
  let end = 0;
  while (start < length && left[start] === right[start]) start++;
  while (end < length - start && left[left.length - end - 1] === right[right.length - end - 1]) end++;
  const changed = element('span', 'merge-inline-change', left.slice(start, left.length - end).join(''));
  code.append(left.slice(0, start).join(''), changed, left.slice(left.length - end).join(''));
  return code;
}

function sourceId(side: Side, index: number) {
  return side + ':' + index;
}

function fromSide(line: ResultLine, side: Side) {
  return line.sources?.some(id => id.startsWith(side + ':')) ?? false;
}

function withoutSide(lines: ResultLine[], side: Side): ResultLine[] {
  return lines.flatMap(line => {
    if (!fromSide(line, side)) return [line];
    const sources = line.sources?.filter(id => !id.startsWith(side + ':')) ?? [];
    return sources.length ? [{ ...line, sources }] : [];
  });
}

function acceptLines(result: ResultLine[], side: Side, lines: string[], insertion: number) {
  const positions = new Map<string, number>();
  let lastOpposite = -1;
  result.forEach((line, index) => {
    for (const id of line.sources ?? []) positions.set(id, index);
    if (fromSide(line, otherSide[side])) lastOpposite = index;
  });
  const hasSide = lines.some((_, index) => positions.has(sourceId(side, index)));
  let cursor = lastOpposite === -1 ? insertion : lastOpposite + 1;
  if (hasSide) {
    // Insert missing lines before the first retained line, or after the nearest preceding one.
    cursor = lines.map((_, index) => positions.get(sourceId(side, index))).find(index => index !== undefined) ?? cursor;
  }
  const additions = new Map<number, ResultLine[]>();
  lines.forEach((text, index) => {
    const id = sourceId(side, index);
    const position = positions.get(id);
    if (position !== undefined) {
      cursor = position + 1;
    } else {
      const at = additions.get(cursor) ?? [];
      at.push({ text, sources: [id] });
      additions.set(cursor, at);
    }
  });
  return [...result.flatMap((line, index) => [...(additions.get(index) ?? []), line]), ...(additions.get(result.length) ?? [])];
}

export function setupMergeEditor(bands: HTMLElement, remaining: HTMLElement, onChange: (edited: boolean) => void) {
  let sections: Section[] | null = null;
  let blocks: ConflictBlock[] = [];
  let visibleBlocks: HTMLElement[] = [];
  let activeBlock = -1;

  function updateRemaining(edited = false) {
    const unresolved = blocks.filter(block => !block.resolved).length;
    remaining.textContent = unresolved ? unresolved + ' 处待确认' : '已确认全部改动';
    onChange(edited);
  }

  function renderBlock(block: ConflictBlock, index: number) {
    const area = element('section', 'merge-block');
    const label = block.review ? '核对合并结果' : '冲突 ' + index;
    area.setAttribute('aria-label', label);
    const band = element('div', 'merge-band');
    const result = element('div', 'merge-cell merge-result');
    const resultRows = element('div', 'merge-result-rows');
    const append = element('button', 'merge-append', '＋ 空行');
    append.type = 'button';
    append.title = '在结果末尾插入空行';
    const resultBody = element('div', 'merge-result-body');
    resultBody.append(resultRows, append);
    const resolve = lineAction('确认此处改动', 'check');
    const resultGutter = element('div', 'merge-result-gutter');
    resultGutter.append(resolve);
    result.append(resultBody, resultGutter);
    const sources = new Map<Side, SourceGroup>();
    const ignored = new Set<Side>();
    let insertion = block.result.length;

    function syncBlock() {
      const included = new Set(block.result.flatMap(line => line.sources ?? []));
      sources.forEach(({ pane, rows, take, ignore, label }, side) => {
        const selected = rows.every((_, index) => included.has(sourceId(side, index)));
        const skipped = ignored.has(side);
        rows.forEach((row, index) => row.classList.toggle('included', included.has(sourceId(side, index))));
        pane.classList.toggle('ignored', skipped);
        pane.classList.toggle('included', selected);
        const partiallySelected = !selected && block.result.some(line => fromSide(line, side));
        const append = !selected && !partiallySelected && block.result.some(line => fromSide(line, otherSide[side]));
        const symbol = side === 'ours' ? 'merge-right' : 'merge-left';
        const arrow = append ? symbol + '-append' : symbol;
        if (take.dataset.icon !== arrow) {
          take.dataset.icon = arrow;
          take.innerHTML = icon(arrow);
        }
        take.setAttribute('aria-pressed', String(selected));
        take.title = (selected ? '从结果移除' : append ? '追加' : partiallySelected ? '补入' : '接纳') + label;
        take.setAttribute('aria-label', take.title);
        ignore.setAttribute('aria-pressed', String(skipped));
        ignore.title = (skipped ? '取消忽略' : '忽略') + label;
        ignore.setAttribute('aria-label', ignore.title);
      });
      area.classList.toggle('resolved', block.resolved);
      resolve.setAttribute('aria-pressed', String(block.resolved));
      resolve.title = block.resolved ? '重新打开此处改动' : '确认此处改动';
      resolve.setAttribute('aria-label', resolve.title);
    }

    function editSide(next: ResultLine[]) {
      block.result = next;
      insertion = next.length;
      block.resolved = false;
      renderResult();
      syncBlock();
      updateRemaining(true);
    }

    function edit(at: number, remove: number, additions: ResultLine[], focus = false) {
      block.result.splice(at, remove, ...additions);
      insertion = at + additions.length;
      block.resolved = false;
      renderResult();
      if (focus) resultRows.querySelectorAll('input')[at]?.focus();
      syncBlock();
      updateRemaining(true);
    }

    function renderResult() {
      resultRows.replaceChildren();
      block.result.forEach((line, rowIndex) => {
        const row = element('div', 'merge-result-row');
        const number = element('span', 'merge-line-number', String(rowIndex + 1));
        number.setAttribute('aria-hidden', 'true');
        const input = element('input', 'merge-line-input');
        input.type = 'text';
        input.spellcheck = false;
        input.autocomplete = 'off';
        input.value = line.text;
        input.setAttribute('aria-label', '结果第 ' + (rowIndex + 1) + ' 行');
        input.addEventListener('focus', () => { insertion = rowIndex + 1; });
        input.addEventListener('input', () => {
          Object.assign(line, { text: input.value, sources: undefined });
          block.resolved = false;
          syncBlock();
          updateRemaining(true);
        });
        input.addEventListener('keydown', event => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          const before = input.value.slice(0, input.selectionStart ?? input.value.length);
          const after = input.value.slice(input.selectionEnd ?? input.value.length);
          edit(rowIndex, 1, [{ text: before }, { text: after }]);
          const next = resultRows.querySelectorAll('input')[rowIndex + 1];
          next?.focus();
          next?.setSelectionRange(0, 0);
        });
        input.addEventListener('paste', event => {
          const pasted = event.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n');
          if (!pasted?.includes('\n')) return;
          event.preventDefault();
          const text = input.value.slice(0, input.selectionStart ?? input.value.length) + pasted
            + input.value.slice(input.selectionEnd ?? input.value.length);
          edit(rowIndex, 1, text.split('\n').map(text => ({ text })), true);
        });
        const remove = lineAction('删除结果第 ' + (rowIndex + 1) + ' 行', 'close');
        remove.addEventListener('click', () => {
          edit(rowIndex, 1, []);
          (resultRows.querySelectorAll('input')[Math.min(rowIndex, block.result.length - 1)] ?? append).focus();
        });
        row.append(number, input, remove);
        resultRows.append(row);
      });
    }

    function sourcePane(lines: string[], opposite: string[], side: Side) {
      const pane = element('div', 'merge-cell merge-source merge-' + side);
      if (!lines.length) {
        pane.append(element('div', 'merge-no-lines', '此侧没有内容'));
        return pane;
      }
      const label = side === 'ours' ? '左侧整段改动' : '右侧整段改动';
      const content = element('div', 'merge-source-lines');
      const rows = lines.map((text, index) => {
        const row = element('div', 'merge-source-row');
        const number = element('span', 'merge-line-number', String(index + 1));
        number.setAttribute('aria-hidden', 'true');
        const code = sourceCode(text, opposite[index]);
        if (side === 'ours') row.append(code, number);
        else row.append(number, code);
        content.append(row);
        return row;
      });
      const gutter = element('div', 'merge-source-gutter');
      const take = lineAction('接纳' + label, side === 'ours' ? 'merge-right' : 'merge-left');
      const ignore = lineAction('忽略' + label, 'close');
      sources.set(side, { pane, rows, take, ignore, label });
      take.addEventListener('click', () => {
        ignored.delete(side);
        const next = take.getAttribute('aria-pressed') === 'true' ? withoutSide(block.result, side)
          : acceptLines(block.result, side, lines, insertion);
        editSide(next);
      });
      ignore.addEventListener('click', () => {
        if (!ignored.delete(side)) {
          ignored.add(side);
          if (block.result.some(line => fromSide(line, side))) {
            editSide(withoutSide(block.result, side));
            return;
          }
        }
        syncBlock();
      });
      if (side === 'ours') {
        gutter.append(ignore, take);
        pane.append(content, gutter);
      } else {
        gutter.append(take, ignore);
        pane.append(gutter, content);
      }
      return pane;
    }

    append.addEventListener('click', () => edit(block.result.length, 0, [{ text: '' }], true));
    resolve.addEventListener('click', () => { block.resolved = !block.resolved; syncBlock(); updateRemaining(); });
    band.append(sourcePane(block.ours, block.theirs, 'ours'), result, sourcePane(block.theirs, block.ours, 'theirs'));
    area.append(band);
    renderResult();
    syncBlock();
    return area;
  }

  function load(next: Section[]) {
    sections = next;
    blocks = [];
    visibleBlocks = [];
    activeBlock = -1;
    bands.replaceChildren();
    let index = 0;
    for (const section of sections) {
      if ('context' in section) {
        if (!section.context.length || (section.context.length === 1 && !section.context[0])) continue;
        const band = element('div', 'merge-band merge-context');
        const text = section.context.join('\n');
        const context = () => section.shared ? element('pre', 'merge-cell', text) : element('div', 'merge-cell');
        band.append(context(), element('pre', 'merge-cell', text), context());
        bands.append(band);
      } else {
        blocks.push(section);
        const block = renderBlock(section, ++index);
        visibleBlocks.push(block);
        bands.append(block);
      }
    }
    updateRemaining();
  }

  return {
    load,
    hasBlocks: () => visibleBlocks.length > 0,
    navigate(direction: -1 | 1) {
      if (!visibleBlocks.length) return;
      visibleBlocks[activeBlock]?.classList.remove('active');
      activeBlock = activeBlock === -1 && direction === -1 ? visibleBlocks.length - 1
        : (activeBlock + direction + visibleBlocks.length) % visibleBlocks.length;
      const block = visibleBlocks[activeBlock];
      block.classList.add('active');
      block.scrollIntoView({ block: 'start' });
    },
    ready: () => Boolean(sections && blocks.every(block => block.resolved)),
    value: () => sections?.flatMap(section => 'context' in section ? section.context : section.result.map(line => line.text)).join('\n') ?? '',
  };
}
