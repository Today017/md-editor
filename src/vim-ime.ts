// Vim のノーマルモードで日本語入力（IME）がオンのままでもコマンドが効くようにする。
//
// IME がオンだと j は「ｊ」、i は「い」、/ は「・」のような文字として届く。
// codemirror-vim はそれをそのままキーとして扱うため、コマンドが効かない。
// ここではノーマルモード中に届いた IME の文字を対応する半角キーに読み替えて Vim に渡し、
// 変換中の文字列は破棄する（文書には何も入らない）。
import { Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';

/** IME が出す文字 → 押されたキー */
const IME_KEYS: Record<string, string> = {
  あ: 'a',
  い: 'i',
  う: 'u',
  え: 'e',
  お: 'o',
  ア: 'a',
  イ: 'i',
  ウ: 'u',
  エ: 'e',
  オ: 'o',
  ー: '-',
  '・': '/',
  '、': ',',
  '。': '.',
  '「': '[',
  '」': ']',
  '『': '{',
  '』': '}',
  '〜': '~',
  '～': '~',
  '￥': '\\',
  '¥': '\\',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
};

export function imeTextToKey(text: string): string | null {
  if (text.length !== 1) return null;
  if (IME_KEYS[text]) return IME_KEYS[text];
  // 全角英数・記号（ｊ、：、？ など）は NFKC で半角になる
  const n = text.normalize('NFKC');
  return n.length === 1 && n.charCodeAt(0) >= 0x21 && n.charCodeAt(0) <= 0x7e ? n : null;
}

interface VimPluginLike {
  handleKey(e: { key: string; preventDefault(): void; stopPropagation(): void }): void;
}

/** 変換中の状態を強制的に終わらせる（codemirror-vim 内部の処理と同じ方法） */
function endComposition(view: EditorView) {
  const parent = view.scrollDOM.parentElement;
  if (!parent || !view.composing) return;
  const sibling = view.scrollDOM.nextSibling;
  const sel = window.getSelection();
  const saved = sel && { an: sel.anchorNode, ao: sel.anchorOffset, fn: sel.focusNode, fo: sel.focusOffset };
  view.scrollDOM.remove();
  parent.insertBefore(view.scrollDOM, sibling);
  try {
    if (saved && sel && saved.an) {
      sel.setPosition(saved.an, saved.ao);
      if (saved.fn) sel.extend(saved.fn, saved.fo);
    }
  } catch {
    /* 選択位置を戻せなくても動作は続ける */
  }
  view.focus();
  view.contentDOM.dispatchEvent(new CustomEvent('compositionend'));
}

export const vimImeSupport = Prec.highest(
  EditorView.inputHandler.of((view, _from, _to, text) => {
    const cm = getCM(view);
    const state = cm?.state as { vim?: { insertMode?: boolean; expectLiteralNext?: boolean }; vimPlugin?: VimPluginLike } | undefined;
    const vim = state?.vim;
    const plugin = state?.vimPlugin;
    if (!vim || vim.insertMode || !plugin) return false;
    if ((cm as unknown as { curOp?: { isVimOp?: boolean } }).curOp?.isVimOp) return false;
    // ASCII はふだん通り keydown で処理される
    if (/^[\x20-\x7e]*$/.test(text)) return false;
    // f / t / r の直後は「その文字へ移動・置換」なので日本語の文字のまま渡す
    if (vim.expectLiteralNext) return false;
    const key = imeTextToKey(text);
    if (key) plugin.handleKey({ key, preventDefault() {}, stopPropagation() {} });
    // 読み替えられない文字でも、ノーマルモードでは文書に入れない
    endComposition(view);
    return true;
  }),
);
