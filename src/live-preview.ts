// ライブプレビュー: Markdown のソースをその場で見た目に反映する。
// カーソルがある要素（見出しは行単位）だけ記号を表示し、それ以外は記号を隠して整形表示する。
import { EditorState, Range, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { renderMath, renderInline } from './render';
import { parseTable, cellRangeInLine, splitPrefix } from './table';

// ---------- ウィジェット ----------

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-md-bullet';
    s.textContent = '•';
    return s;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = 'cm-md-checkbox' + (this.checked ? ' checked' : '');
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.checked));
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(box);
      const ch = view.state.sliceDoc(pos + 1, pos + 2);
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: ch === ' ' ? 'x' : ' ' } });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-md-hr';
    return s;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(o: ImageWidget) {
    return o.src === this.src && o.alt === this.alt;
  }
  toDOM() {
    if (!/^(https?:|data:image\/|blob:)/i.test(this.src)) {
      const s = document.createElement('span');
      s.className = 'cm-md-image-missing';
      s.textContent = `🖼 ${this.alt || this.src}`;
      return s;
    }
    const img = document.createElement('img');
    img.className = 'cm-md-image';
    img.src = this.src;
    img.alt = this.alt;
    return img;
  }
}

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super();
  }
  eq(o: MathWidget) {
    return o.tex === this.tex && o.display === this.display;
  }
  toDOM(view: EditorView) {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'cm-md-math-block' : 'cm-md-math-inline';
    el.innerHTML = renderMath(this.tex, this.display);
    if (this.display) {
      // クリックで数式の中身の先頭にカーソルを置いて編集できるようにする
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const pos = view.posAtDOM(el);
        const line = view.state.doc.lineAt(pos);
        const inner = line.text.trim() === '$$' && line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1).from : pos + 2;
        view.dispatch({ selection: { anchor: inner } });
        view.focus();
      });
    }
    return el;
  }
  ignoreEvent() {
    return !this.display ? false : true;
  }
}

/** 編集中のブロック数式の下に出すプレビュー */
class MathPreviewWidget extends MathWidget {
  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-md-math-preview';
    el.innerHTML = renderMath(this.tex, true);
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

class TableWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  eq(o: TableWidget) {
    return o.source === this.source;
  }
  toDOM(view: EditorView) {
    const lines = this.source.split('\n');
    // 引用記号・字下げを除いた部分を表として読む
    const m = parseTable(lines.map((l) => splitPrefix(l)[1]));
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-table-widget';
    const prefix = splitPrefix(lines[0])[0];
    if (prefix.includes('>')) wrap.classList.add('in-quote');
    else if (prefix.length) wrap.style.paddingLeft = `${prefix.length}ch`;
    let html = '<table><thead><tr>';
    const cell = (tag: string, text: string, r: number, c: number) => {
      const a = m.aligns[c];
      return `<${tag} data-r="${r}" data-c="${c}"${a ? ` style="text-align:${a}"` : ''}>${renderInline(text)}</${tag}>`;
    };
    m.rows[0].forEach((t, c) => (html += cell('th', t, 0, c)));
    html += '</tr></thead><tbody>';
    m.rows.slice(1).forEach((row, i) => {
      html += '<tr>' + row.map((t, c) => cell('td', t, i + 1, c)).join('') + '</tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
    wrap.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement;
      const a = target.closest('a');
      if (a && (e.metaKey || e.ctrlKey)) return; // リンクを開く
      e.preventDefault();
      const td = target.closest('td,th') as HTMLElement | null;
      const start = view.posAtDOM(wrap);
      let anchor = start;
      if (td) {
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        const lineIdx = r === 0 ? 0 : r + 1;
        const line = view.state.doc.line(view.state.doc.lineAt(start).number + lineIdx);
        const [p, body] = splitPrefix(line.text);
        anchor = line.from + p.length + cellRangeInLine(body, c)[1];
      }
      view.dispatch({ selection: { anchor } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

// ---------- デコレーション ----------

const hidden = Decoration.replace({});
const wideMark = Decoration.mark({ class: 'cm-md-wide' });
const WIDE_RUN = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]+/gu;
const mark = (cls: string) => Decoration.mark({ class: cls });
const line = (cls: string) => Decoration.line({ class: cls });

const markCls: Record<string, string> = {
  Emphasis: 'cm-md-em',
  StrongEmphasis: 'cm-md-strong',
  Strikethrough: 'cm-md-strike',
  InlineCode: 'cm-md-code',
};

function buildDecorations(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const doc = state.doc;
  const ranges = state.selection.ranges;
  const touches = (from: number, to: number) => ranges.some((r) => r.from <= to && r.to >= from);
  const lineTouched = (pos: number) => {
    const l = doc.lineAt(pos);
    return touches(l.from, l.to);
  };
  const hide = (from: number, to: number) => {
    if (to > from) decos.push(hidden.range(from, to));
  };
  /** 記号 + 直後の空白 1 つを隠す */
  const hideWithSpace = (n: SyntaxNode) => hide(n.from, doc.sliceString(n.to, n.to + 1) === ' ' ? n.to + 1 : n.to);
  const eachLine = (from: number, to: number, fn: (l: { from: number; to: number; number: number }, i: number, last: boolean) => void) => {
    const first = doc.lineAt(from).number;
    const lastN = doc.lineAt(to).number;
    for (let n = first; n <= lastN; n++) fn(doc.line(n), n - first, n === lastN);
  };

  const tree = syntaxTree(state);
  /** その行が表の一部か */
  const inTable = (pos: number) => {
    for (let n: SyntaxNode | null = tree.resolveInner(doc.lineAt(pos).to, -1); n; n = n.parent) if (n.name === 'Table') return true;
    return false;
  };

  tree.iterate({
    enter: (ref) => {
      const name = ref.name;
      const node = ref.node;

      // 見出し
      const h = /^ATXHeading(\d)$/.exec(name);
      if (h) {
        decos.push(line(`cm-md-h cm-md-h${h[1]}`).range(doc.lineAt(node.from).from));
        if (!lineTouched(node.from)) {
          for (let c = node.firstChild; c; c = c.nextSibling) {
            if (c.name === 'HeaderMark') {
              // 先頭の # は後ろの空白ごと、末尾の閉じ # は前の空白ごと隠す
              if (c.from === node.from) hideWithSpace(c);
              else hide(doc.sliceString(c.from - 1, c.from) === ' ' ? c.from - 1 : c.from, c.to);
            }
          }
        }
        return;
      }
      const sh = /^SetextHeading(\d)$/.exec(name);
      if (sh) {
        eachLine(node.from, node.to, (l, _i, last) => {
          if (!last) decos.push(line(`cm-md-h cm-md-h${sh[1]}`).range(l.from));
          else decos.push(line('cm-md-setext-mark').range(l.from));
        });
        return;
      }

      if (name in markCls) {
        if (node.to > node.from) decos.push(mark(markCls[name]).range(node.from, node.to));
        if (!touches(node.from, node.to)) {
          for (let c = node.firstChild; c; c = c.nextSibling) {
            if (c.name === 'EmphasisMark' || c.name === 'StrikethroughMark' || c.name === 'CodeMark') hide(c.from, c.to);
          }
        }
        return name !== 'InlineCode';
      }

      switch (name) {
        case 'Link': {
          const marks = node.getChildren('LinkMark');
          if (marks.length >= 2) {
            const url = node.getChild('URL');
            decos.push(
              Decoration.mark({ class: 'cm-md-link', attributes: url ? { 'data-href': doc.sliceString(url.from, url.to) } : {} }).range(marks[0].to, marks[1].from),
            );
            if (!touches(node.from, node.to)) {
              hide(marks[0].from, marks[0].to);
              hide(marks[1].from, node.to);
            }
          }
          return;
        }
        case 'Image': {
          if (!touches(node.from, node.to)) {
            const url = node.getChild('URL');
            const marks = node.getChildren('LinkMark');
            const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : '';
            if (url) {
              decos.push(Decoration.replace({ widget: new ImageWidget(doc.sliceString(url.from, url.to), alt) }).range(node.from, node.to));
              return false;
            }
          }
          return;
        }
        case 'Autolink':
          if (!touches(node.from, node.to)) for (const m of node.getChildren('LinkMark')) hide(m.from, m.to);
          return;
        case 'URL': {
          const p = node.parent?.name;
          if (p !== 'Link' && p !== 'Image') {
            decos.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': doc.sliceString(node.from, node.to) } }).range(node.from, node.to));
          }
          return;
        }
        case 'Blockquote':
          eachLine(node.from, node.to, (l) => decos.push(line('cm-md-quote').range(l.from)));
          return;
        case 'QuoteMark':
          // 表の行は、編集中に列がずれないよう引用記号を隠さない（表示中は表ごと置き換わる）
          if (!lineTouched(node.from) && !inTable(node.from)) hideWithSpace(node);
          return;
        case 'ListMark': {
          const list = node.parent?.parent?.name;
          const isTask = node.nextSibling?.name === 'Task';
          if (list === 'BulletList' && !touches(node.from, node.to)) {
            if (isTask) hideWithSpace(node);
            else decos.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
          } else {
            decos.push(mark('cm-md-listmark').range(node.from, node.to));
          }
          return;
        }
        case 'TaskMarker': {
          const checked = /x/i.test(doc.sliceString(node.from, node.to));
          if (!touches(node.from, node.to)) decos.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(node.from, node.to));
          if (checked) {
            const l = doc.lineAt(node.from);
            if (node.to + 1 < l.to) decos.push(mark('cm-md-task-done').range(node.to + 1, l.to));
          }
          return;
        }
        case 'FencedCode':
        case 'CodeBlock':
          eachLine(node.from, node.to, (l, i, last) => {
            let cls = 'cm-md-codeblock';
            if (i === 0) cls += ' cm-md-codeblock-begin';
            if (last) cls += ' cm-md-codeblock-end';
            decos.push(line(cls).range(l.from));
          });
          return;
        case 'HorizontalRule':
          if (!lineTouched(node.from)) decos.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
          return false;
        case 'Table': {
          const from = doc.lineAt(node.from).from;
          const to = doc.lineAt(node.to).to;
          if (touches(from, to)) {
            eachLine(from, to, (l) => {
              decos.push(line('cm-md-table-src').range(l.from));
              // 全角文字を半角 2 文字分の幅に揃え、整形した列がずれないようにする
              const text = doc.sliceString(l.from, l.to);
              for (const m of text.matchAll(WIDE_RUN)) decos.push(wideMark.range(l.from + m.index!, l.from + m.index! + m[0].length));
            });
          } else {
            decos.push(Decoration.replace({ widget: new TableWidget(doc.sliceString(from, to)), block: true }).range(from, to));
          }
          return false;
        }
        case 'BlockMath': {
          const marks = node.getChildren('BlockMathMark');
          const closed = marks.length === 2;
          const tex = closed ? doc.sliceString(marks[0].to, marks[1].from).trim() : '';
          const from = doc.lineAt(node.from).from;
          const to = doc.lineAt(node.to).to;
          if (closed && !touches(from, to)) {
            decos.push(Decoration.replace({ widget: new MathWidget(tex, true), block: true }).range(from, to));
          } else {
            eachLine(from, to, (l) => decos.push(line('cm-md-math-src').range(l.from)));
            if (closed && tex) decos.push(Decoration.widget({ widget: new MathPreviewWidget(tex, true), block: true, side: 1 }).range(to));
          }
          return false;
        }
        case 'InlineMath': {
          const marks = node.getChildren('InlineMathMark');
          if (marks.length === 2 && !touches(node.from, node.to)) {
            decos.push(Decoration.replace({ widget: new MathWidget(doc.sliceString(marks[0].to, marks[1].from), false) }).range(node.from, node.to));
          } else {
            decos.push(mark('cm-md-math-src').range(node.from, node.to));
          }
          return false;
        }
      }
    },
  });
  return Decoration.set(decos, true);
}

const livePreviewField = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return buildDecorations(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** ⌘/Ctrl + クリックでリンクを開く */
const linkClick = EditorView.domEventHandlers({
  mousedown(e) {
    if (!(e.metaKey || e.ctrlKey)) return false;
    const el = (e.target as HTMLElement).closest('[data-href]') as HTMLElement | null;
    const href = el?.dataset.href;
    if (!href || !/^(https?:|mailto:)/i.test(href)) return false;
    e.preventDefault();
    window.open(href, '_blank', 'noopener');
    return true;
  },
});

/**
 * 矢印キー / Vim の j・k で、表や数式など「ブロックごと置き換えた範囲」を飛び越さず、
 * その中に入れるようにする（入るとソース表示に切り替わる）。
 */
const enterBlocks = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection || tr.isUserEvent('select.pointer')) return tr;
  const sel = tr.selection.main;
  const old = tr.startState.selection.main.head;
  const head = sel.head;
  if (old === head || tr.selection.ranges.length > 1) return tr;
  const deco = tr.startState.field(livePreviewField, false);
  if (!deco) return tr;
  const doc = tr.startState.doc;
  const oldLine = doc.lineAt(old).number;
  let target = -1;
  deco.between(Math.min(old, head), Math.max(old, head), (from, to, value) => {
    if (!value.spec.block || from === to) return;
    if (head > old && from > old && head > to && doc.lineAt(from).number === oldLine + 1) target = from;
    else if (head < old && to < old && head < from && doc.lineAt(to).number === oldLine - 1) target = to;
    if (target >= 0) return false;
  });
  if (target < 0) return tr;
  return [tr, { selection: sel.empty ? { anchor: target } : { anchor: sel.anchor, head: target }, sequential: true }];
});

export const livePreview = [livePreviewField, linkClick, enterBlocks];
