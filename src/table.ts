// 表（GFM テーブル）の GUI 補助:
//  - 表の中にカーソルがあると、上にツールバー（行・列の追加/削除、揃え、整形）を出す
//  - Tab / Shift+Tab でセル移動、Enter で次の行へ（最終行なら行を追加）
//  - 列幅は全角文字を 2 として自動整形
import { EditorState, StateField, Prec } from '@codemirror/state';
import { EditorView, Tooltip, TooltipView, showTooltip, keymap } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { getCM } from '@replit/codemirror-vim';

export type Align = 'left' | 'center' | 'right' | null;
export interface TableModel {
  rows: string[][]; // rows[0] がヘッダー
  aligns: Align[];
}

// ---------- 解析・整形 ----------

export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      cur += ch + s[i + 1];
      i++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseAlign(cell: string): Align {
  const c = cell.trim();
  const l = c.startsWith(':');
  const r = c.endsWith(':');
  return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
}

export function parseTable(lines: string[]): TableModel {
  const header = splitRow(lines[0] ?? '');
  const delim = lines.length > 1 ? splitRow(lines[1]) : [];
  const body = lines.slice(2).map(splitRow);
  const n = Math.max(header.length, delim.length, ...body.map((r) => r.length), 1);
  const pad = (r: string[]) => [...r, ...Array(Math.max(0, n - r.length)).fill('')].slice(0, n);
  return {
    rows: [pad(header), ...body.map(pad)],
    aligns: pad(delim).map((c) => (c ? parseAlign(c) : null)),
  };
}

/** 等幅フォントでの表示幅（全角 = 2） */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe4f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff) ||
      (c >= 0x20000 && c <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}

interface Formatted {
  text: string;
  /** cells[r][c] = セル内容の [start, end)（text 内のオフセット） */
  cells: [number, number][][];
}

export function formatTable(m: TableModel): Formatted {
  const n = m.aligns.length;
  const widths = Array.from({ length: n }, (_, c) => Math.max(3, ...m.rows.map((r) => displayWidth(r[c] ?? ''))));
  const lines: string[] = [];
  const cells: [number, number][][] = [];
  let offset = 0;
  const pushRow = (row: string[]) => {
    let line = '|';
    const pos: [number, number][] = [];
    row.forEach((content, c) => {
      const space = widths[c] - displayWidth(content);
      const a = m.aligns[c];
      const left = a === 'right' ? space : a === 'center' ? Math.floor(space / 2) : 0;
      line += ' ' + ' '.repeat(left);
      const start = offset + line.length;
      pos.push([start, start + content.length]);
      line += content + ' '.repeat(space - left) + ' |';
    });
    cells.push(pos);
    lines.push(line);
    offset += line.length + 1;
  };
  pushRow(m.rows[0]);
  const delim =
    '|' +
    m.aligns
      .map((a, c) => {
        const w = widths[c];
        const d =
          a === 'center' ? ':' + '-'.repeat(w - 2) + ':' : a === 'right' ? '-'.repeat(w - 1) + ':' : a === 'left' ? ':' + '-'.repeat(w - 1) : '-'.repeat(w);
        return ' ' + d + ' |';
      })
      .join('');
  lines.push(delim);
  offset += delim.length + 1;
  m.rows.slice(1).forEach(pushRow);
  return { text: lines.join('\n'), cells };
}

/** 行テキスト中のカーソル位置 ch が何列目のセルか */
function columnAt(line: string, ch: number): number {
  let count = 0;
  for (let i = 0; i < ch && i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '|') count++;
  }
  return /^\s*\|/.test(line) ? count - 1 : count;
}

/** 行テキスト中の c 列目セル内容の範囲（前後空白を除く） */
export function cellRangeInLine(line: string, c: number): [number, number] {
  const lead = /^\s*\|/.test(line);
  let col = lead ? -1 : 0;
  let start = lead ? -1 : 0;
  for (let i = 0; i <= line.length; i++) {
    const ch = line[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '|' || i === line.length) {
      if (col === c && start >= 0) {
        let s = start;
        let e = i;
        while (s < e && line[s] === ' ') s++;
        while (e > s && line[e - 1] === ' ') e--;
        return [s, e];
      }
      col++;
      start = i + 1;
    }
  }
  return [line.length, line.length];
}

// ---------- エディタとの接続 ----------

export interface TableContext {
  from: number;
  to: number;
  model: TableModel;
  row: number;
  col: number;
}

export function findTableNode(state: EditorState, pos: number) {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === 'Table') return n;
    }
  }
  return null;
}

export function getTableContext(state: EditorState, pos = state.selection.main.head): TableContext | null {
  const node = findTableNode(state, pos);
  if (!node) return null;
  const doc = state.doc;
  const first = doc.lineAt(node.from);
  const last = doc.lineAt(node.to);
  const lines: string[] = [];
  for (let i = first.number; i <= last.number; i++) lines.push(doc.line(i).text);
  const model = parseTable(lines);
  const cur = doc.lineAt(pos);
  const li = cur.number - first.number;
  const row = li <= 1 ? 0 : li - 1;
  const col = Math.min(Math.max(columnAt(cur.text, pos - cur.from), 0), model.aligns.length - 1);
  return { from: first.from, to: last.to, model, row, col };
}

function apply(view: EditorView, ctx: TableContext, model: TableModel, r: number, c: number, after = '') {
  const f = formatTable(model);
  r = Math.max(0, Math.min(r, model.rows.length - 1));
  c = Math.max(0, Math.min(c, model.aligns.length - 1));
  const anchor = ctx.from + f.cells[r][c][1];
  view.dispatch({
    changes: { from: ctx.from, to: ctx.to, insert: f.text + after },
    selection: after ? { anchor: ctx.from + f.text.length + after.length } : { anchor },
    scrollIntoView: true,
    userEvent: 'input.table',
  });
}

const emptyRow = (n: number) => Array(n).fill('');

export type TableOp =
  | 'rowAbove'
  | 'rowBelow'
  | 'deleteRow'
  | 'colLeft'
  | 'colRight'
  | 'deleteCol'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'format'
  | 'next'
  | 'prev'
  | 'enter';

export function runTableOp(view: EditorView, op: TableOp): boolean {
  const ctx = getTableContext(view.state);
  if (!ctx) return false;
  const m: TableModel = { rows: ctx.model.rows.map((r) => [...r]), aligns: [...ctx.model.aligns] };
  const n = m.aligns.length;
  const { row, col } = ctx;
  const lastRow = m.rows.length - 1;
  switch (op) {
    case 'rowAbove':
    case 'rowBelow': {
      const at = Math.max(1, op === 'rowAbove' ? row : row + 1);
      m.rows.splice(at, 0, emptyRow(n));
      apply(view, ctx, m, at, col);
      return true;
    }
    case 'deleteRow':
      if (row === 0) return true; // ヘッダーは消さない
      m.rows.splice(row, 1);
      apply(view, ctx, m, Math.min(row, m.rows.length - 1), col);
      return true;
    case 'colLeft':
    case 'colRight': {
      const at = op === 'colLeft' ? col : col + 1;
      m.rows.forEach((r) => r.splice(at, 0, ''));
      m.aligns.splice(at, 0, null);
      apply(view, ctx, m, row, at);
      return true;
    }
    case 'deleteCol':
      if (n <= 1) return true;
      m.rows.forEach((r) => r.splice(col, 1));
      m.aligns.splice(col, 1);
      apply(view, ctx, m, row, Math.min(col, n - 2));
      return true;
    case 'alignLeft':
    case 'alignCenter':
    case 'alignRight': {
      const a: Align = op === 'alignLeft' ? 'left' : op === 'alignCenter' ? 'center' : 'right';
      m.aligns[col] = m.aligns[col] === a ? null : a;
      apply(view, ctx, m, row, col);
      return true;
    }
    case 'format':
      apply(view, ctx, m, row, col);
      return true;
    case 'next':
      if (col + 1 < n) apply(view, ctx, m, row, col + 1);
      else {
        if (row === lastRow) m.rows.push(emptyRow(n));
        apply(view, ctx, m, row + 1, 0);
      }
      return true;
    case 'prev':
      if (col > 0) apply(view, ctx, m, row, col - 1);
      else if (row > 0) apply(view, ctx, m, row - 1, n - 1);
      else apply(view, ctx, m, 0, 0);
      return true;
    case 'enter':
      // 最終行が空のまま Enter → その行を消して表を抜ける
      if (row === lastRow && row > 0 && m.rows[row].every((c) => c === '')) {
        m.rows.pop();
        // 表の直後の行は表の続きとみなされるので、空行を 1 つ挟んでから抜ける
        apply(view, ctx, m, 0, 0, '\n\n');
        return true;
      }
      if (row === lastRow) m.rows.push(emptyRow(n));
      apply(view, ctx, m, row + 1, col);
      return true;
  }
}

/** カーソル位置に rows×cols（ヘッダー含まず）の表を挿入 */
export function insertTable(view: EditorView, bodyRows: number, cols: number) {
  const m: TableModel = {
    rows: Array.from({ length: bodyRows + 1 }, () => emptyRow(cols)),
    aligns: Array(cols).fill(null),
  };
  const f = formatTable(m);
  const state = view.state;
  const line = state.doc.lineAt(state.selection.main.head);
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const needAfter = next && next.text.trim() !== '' ? '\n' : '';
  let from: number;
  let prefix: string;
  if (line.text.trim() === '') {
    from = line.from;
    const prev = line.number > 1 ? state.doc.line(line.number - 1) : null;
    prefix = prev && prev.text.trim() !== '' ? '\n' : '';
  } else {
    from = line.to;
    prefix = '\n\n';
  }
  view.dispatch({
    changes: { from, to: line.text.trim() === '' ? line.to : from, insert: prefix + f.text + needAfter },
    selection: { anchor: from + prefix.length + f.cells[0][0][0] },
    scrollIntoView: true,
  });
  view.focus();
}

// ---------- ツールバー（ツールチップ） ----------

const BUTTONS: ([string, TableOp, string] | '|')[] = [
  ['＋↑', 'rowAbove', '上に行を追加'],
  ['＋↓', 'rowBelow', '下に行を追加'],
  ['−行', 'deleteRow', '行を削除'],
  '|',
  ['＋←', 'colLeft', '左に列を追加'],
  ['＋→', 'colRight', '右に列を追加'],
  ['−列', 'deleteCol', '列を削除'],
  '|',
  ['左', 'alignLeft', '左揃え'],
  ['中', 'alignCenter', '中央揃え'],
  ['右', 'alignRight', '右揃え'],
  '|',
  ['整形', 'format', '列幅を揃える'],
];

function createToolbar(view: EditorView): TooltipView {
  const dom = document.createElement('div');
  dom.className = 'cm-table-toolbar';
  const alignBtns = new Map<Align, HTMLButtonElement>();
  for (const b of BUTTONS) {
    if (b === '|') {
      dom.appendChild(Object.assign(document.createElement('span'), { className: 'sep' }));
      continue;
    }
    const [label, op, title] = b;
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault(); // エディタのフォーカスを保つ
      runTableOp(view, op);
    });
    if (op === 'alignLeft') alignBtns.set('left', btn);
    if (op === 'alignCenter') alignBtns.set('center', btn);
    if (op === 'alignRight') alignBtns.set('right', btn);
    dom.appendChild(btn);
  }
  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.textContent = 'Tab: 次のセル  Enter: 次の行';
  dom.appendChild(hint);
  const sync = (state: EditorState) => {
    const ctx = getTableContext(state);
    const a = ctx ? ctx.model.aligns[ctx.col] : null;
    alignBtns.forEach((btn, key) => btn.classList.toggle('active', key === a));
  };
  sync(view.state);
  return {
    dom,
    update(u) {
      if (u.docChanged || u.selectionSet) sync(u.state);
    },
  };
}

function tableTooltip(state: EditorState): Tooltip | null {
  const sel = state.selection.main;
  const node = findTableNode(state, sel.head);
  if (!node) return null;
  return { pos: state.doc.lineAt(node.from).from, above: true, arrow: false, create: createToolbar };
}

const tableTooltipField = StateField.define<Tooltip | null>({
  create: tableTooltip,
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && syntaxTree(tr.state) === syntaxTree(tr.startState)) return value;
    const next = tableTooltip(tr.state);
    // 同じ表の中での移動なら DOM を作り直さない
    if (value && next && tr.changes.mapPos(value.pos) === next.pos) return value.pos === next.pos ? value : { ...value, pos: next.pos };
    return next;
  },
  provide: (f) => showTooltip.from(f),
});

/** Vim のノーマルモード中はキーを奪わない */
function inVimNormal(view: EditorView) {
  const cm = getCM(view);
  const vim = cm?.state?.vim as { insertMode?: boolean } | undefined;
  return !!vim && !vim.insertMode;
}

const tableKeymap = Prec.highest(
  keymap.of([
    { key: 'Tab', run: (v) => !inVimNormal(v) && runTableOp(v, 'next') },
    { key: 'Shift-Tab', run: (v) => !inVimNormal(v) && runTableOp(v, 'prev') },
    {
      key: 'Enter',
      run: (v) => !inVimNormal(v) && v.state.selection.main.empty && runTableOp(v, 'enter'),
    },
  ]),
);

export const tableSupport = [tableTooltipField, tableKeymap];
