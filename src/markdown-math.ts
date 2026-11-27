// lezer-markdown 用の数式拡張: インライン `$...$` とブロック `$$ ... $$`
import type { MarkdownConfig, BlockContext, Line } from '@lezer/markdown';
import { tags as t } from '@lezer/highlight';

const DOLLAR = 36;
const BACKSLASH = 92;

function isSpace(c: number) {
  return c === 32 || c === 9 || c === 10 || c === -1;
}
function isDigit(c: number) {
  return c >= 48 && c <= 57;
}

function startsBlockMath(line: Line) {
  return line.next === DOLLAR && line.text.charCodeAt(line.pos + 1) === DOLLAR;
}

export const MathExtension: MarkdownConfig = {
  defineNodes: [
    { name: 'InlineMath', style: t.special(t.content) },
    { name: 'InlineMathMark', style: t.processingInstruction },
    { name: 'BlockMath', block: true },
    { name: 'BlockMathMark', style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: 'InlineMath',
      before: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== DOLLAR) return -1;
        const double = cx.char(pos + 1) === DOLLAR;
        const len = double ? 2 : 1;
        const contentStart = pos + len;
        // `$ 1` のように $ の直後が空白なら数式とみなさない（金額表記対策）
        if (!double && isSpace(cx.char(contentStart))) return -1;
        for (let i = contentStart; i < cx.end; i++) {
          const c = cx.char(i);
          if (c === BACKSLASH) {
            i++;
            continue;
          }
          if (c !== DOLLAR) continue;
          if (double) {
            if (cx.char(i + 1) !== DOLLAR) continue;
            if (i === contentStart) return -1;
            return cx.addElement(
              cx.elt('InlineMath', pos, i + 2, [
                cx.elt('InlineMathMark', pos, contentStart),
                cx.elt('InlineMathMark', i, i + 2),
              ]),
            );
          }
          if (i === contentStart) return -1;
          // 閉じ $ の直前が空白 / 直後が数字なら閉じとみなさない（"$5 と $10" 対策）
          if (isSpace(cx.char(i - 1)) || isDigit(cx.char(i + 1))) continue;
          return cx.addElement(
            cx.elt('InlineMath', pos, i + 1, [
              cx.elt('InlineMathMark', pos, contentStart),
              cx.elt('InlineMathMark', i, i + 1),
            ]),
          );
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'FencedCode',
      parse(cx: BlockContext, line: Line) {
        if (!startsBlockMath(line)) return false;
        const from = cx.lineStart + line.pos;
        const marks = [cx.elt('BlockMathMark', from, from + 2)];
        const rest = line.text.slice(line.pos + 2).trimEnd();
        // 1 行で閉じている: $$ x^2 $$
        if (rest.length >= 2 && rest.endsWith('$$')) {
          const end = from + 2 + rest.length;
          marks.push(cx.elt('BlockMathMark', end - 2, end));
          cx.nextLine();
          cx.addElement(cx.elt('BlockMath', from, end, marks));
          return true;
        }
        let end = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          // 閉じ $$ がないまま空行に来たらそこで打ち切る（文書の残りが全部数式になるのを防ぐ）
          if (line.text.trim() === '') break;
          const text = line.text.trimEnd();
          if (text.endsWith('$$')) {
            end = cx.lineStart + text.length;
            marks.push(cx.elt('BlockMathMark', end - 2, end));
            cx.nextLine();
            break;
          }
          end = cx.lineStart + line.text.length;
        }
        cx.addElement(cx.elt('BlockMath', from, end, marks));
        return true;
      },
      // 段落の直後に $$ を書いた場合もブロック数式として扱う
      endLeaf(_cx, line) {
        return startsBlockMath(line);
      },
    },
  ],
};
