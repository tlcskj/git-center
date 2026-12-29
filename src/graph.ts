export interface Commit {
  hash: string;
  parents: string[];
  author: string;
  date: string;
  message: string;
  refs: string[];
  pending: boolean;
  undoCount: number | null;
}

const colors = ['var(--accent)', 'var(--tag)', 'var(--positive)', 'var(--modified)', 'var(--negative)', 'var(--muted)'];

export function drawGraph(history: Commit[]): string[] {
  const lanes: (string | null)[] = [];
  const graphics = history.map((commit, row) => {
    if (!lanes.includes(commit.hash)) {
      const empty = lanes.indexOf(null);
      if (empty === -1) lanes.push(commit.hash);
      else lanes[empty] = commit.hash;
    }
    const col = lanes.indexOf(commit.hash);
    const before = [...lanes];
    lanes[col] = null;
    const parents = commit.parents.map((hash, index) => {
      const existing = lanes.indexOf(hash);
      if (existing !== -1) return existing;
      let destination = index === 0 ? col : lanes.indexOf(null);
      if (destination === -1) destination = lanes.length;
      lanes[destination] = hash;
      return destination;
    });
    const x = (column: number) => 16 + column * 13;
    const tint = (column: number) => colors[column % colors.length];
    const paths = before.map((hash, index) => {
      if (!hash || (row === 0 && index === col)) return '';
      const end = index === col ? 24 : 48;
      return '<path class="graph-path" style="color:' + tint(index) + '" d="M' + x(index) + ' 0V' + end + '"/>';
    });
    for (const parent of parents) {
      const coords = parent === col ? 'M' + x(col) + ' 24V48'
        : 'M' + x(col) + ' 24C' + x(col) + ' 37 ' + x(parent) + ' 35 ' + x(parent) + ' 48';
      paths.push('<path class="graph-path" style="color:' + tint(parent) + '" d="' + coords + '"/>');
    }
    const ring = row === 0 || commit.parents.length > 1;
    const circle = (className: string, radius: number) => '<circle class="' + className + '" style="color:' + tint(col)
      + '" cx="' + x(col) + '" cy="24" r="' + radius + '"/>';
    return paths.join('') + (ring ? circle('graph-ring', 6) : '') + circle('graph-node', ring ? 3 : 4.25);
  });
  const width = Math.max(52, 30 + (lanes.length - 1) * 13);
  return graphics.map(shape => '<svg class="history-graph" style="width:' + width + 'px" width="' + width
    + '" height="48" viewBox="0 0 ' + width + ' 48" aria-hidden="true">' + shape + '</svg>');
}
