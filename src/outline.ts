// 見出しの一覧（アウトライン）を構文木から取り出す
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';

export interface Heading {
  level: number;
  text: string;
  from: number;
}

/** 見出しテキストから Markdown の記号を取り除いて表示用にする */
function plain(text: string): string {
  return (
    text
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\$([^$]+)\$/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim() || '（空の見出し）'
  );
}

export function extractHeadings(state: EditorState): Heading[] {
  const doc = state.doc;
  const tree = ensureSyntaxTree(state, doc.length, 100) ?? syntaxTree(state);
  const out: Heading[] = [];
  tree.iterate({
    enter(n) {
      const m = /^(ATX|Setext)Heading(\d)$/.exec(n.name);
      if (!m) return;
      const level = Number(m[2]);
      const text =
        m[1] === 'ATX'
          ? doc
              .sliceString(n.from, n.to)
              .replace(/^#{1,6}[ \t]*/, '')
              .replace(/[ \t]+#+[ \t]*$/, '')
          : doc.lineAt(n.from).text;
      out.push({ level, text: plain(text), from: n.from });
      return false;
    },
  });
  return out;
}
