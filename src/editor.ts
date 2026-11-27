import { Compartment, EditorSelection, EditorState, Extension } from '@codemirror/state';
import { EditorView, ViewUpdate, keymap, drawSelection, dropCursor, placeholder } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap, indentMore, indentLess } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { HighlightStyle, syntaxHighlighting, indentUnit } from '@codemirror/language';
import { searchKeymap, search } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import { vim } from '@replit/codemirror-vim';
import { MathExtension } from './markdown-math';
import { vimImeSupport } from './vim-ime';
import { livePreview } from './live-preview';
import { tableSupport } from './table';

export const vimCompartment = new Compartment();
export const vimExtension = (on: boolean): Extension => (on ? [vim({ status: true }), vimImeSupport] : []);

const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName], color: 'var(--muted)' },
  { tag: [t.link, t.url], color: 'var(--accent)' },
  { tag: t.quote, color: 'var(--text-soft)' },
  { tag: t.atom, color: 'var(--muted)' },
  // コードブロック内のシンタックスハイライト
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--syn-string)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-func)' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--syn-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--syn-prop)' },
  { tag: t.tagName, color: 'var(--syn-keyword)' },
]);

/** 選択範囲を記号で囲む（既に囲まれていれば外す） */
function toggleWrap(marker: string) {
  return (view: EditorView) => {
    const { state } = view;
    const len = marker.length;
    view.dispatch(
      state.changeByRange((range) => {
        const before = state.sliceDoc(range.from - len, range.from);
        const after = state.sliceDoc(range.to, range.to + len);
        if (before === marker && after === marker) {
          return {
            changes: [
              { from: range.from - len, to: range.from },
              { from: range.to, to: range.to + len },
            ],
            range: EditorSelection.range(range.from - len, range.to - len),
          };
        }
        return {
          changes: [
            { from: range.from, insert: marker },
            { from: range.to, insert: marker },
          ],
          range: EditorSelection.range(range.from + len, range.to + len),
        };
      }),
    );
    return true;
  };
}

function insertLink(view: EditorView) {
  const { state } = view;
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  const insert = `[${text}]()`;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    // テキストがあれば URL 欄へ、なければリンクテキスト欄へ
    selection: { anchor: text ? r.from + insert.length - 1 : r.from + 1 },
  });
  return true;
}

export interface EditorHooks {
  onChange: (state: EditorState) => void;
  onUpdate?: (update: ViewUpdate) => void;
}

export function baseExtensions(vimOn: boolean, hooks: EditorHooks): Extension[] {
  return [
    vimCompartment.of(vimExtension(vimOn)), // vim は他のキーマップより先に置く
    history(),
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    EditorState.tabSize.of(4),
    indentUnit.of('    '),
    markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [MathExtension] }),
    syntaxHighlighting(highlight),
    livePreview,
    tableSupport,
    search({ top: true }),
    placeholder('# と入力して見出しから書き始めましょう'),
    keymap.of([
      { key: 'Mod-b', run: toggleWrap('**') },
      { key: 'Mod-i', run: toggleWrap('*') },
      { key: 'Mod-e', run: toggleWrap('`') },
      { key: 'Mod-Shift-x', run: toggleWrap('~~') },
      { key: 'Mod-k', run: insertLink },
      { key: 'Tab', run: indentMore },
      { key: 'Shift-Tab', run: indentLess },
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) hooks.onChange(u.state);
      hooks.onUpdate?.(u);
    }),
  ];
}
