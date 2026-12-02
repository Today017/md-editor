# Markdown Notes

ブラウザだけで動く、シンプルなライブプレビュー型 Markdown エディタ。

- 入力した Markdown がその場で整形表示される（`# ` で即見出しなど）。カーソルのある要素だけ記号が見える
- 数式（KaTeX）: `$...$` / `$$ ... $$`
- 表: クリックで編集、ツールバーで行・列の追加/削除・揃え、Tab / Enter でセル移動、列幅の自動整形
- 複数ファイルの作成・名前変更・削除・インポート・.md ダウンロード
- フォルダ分け（入れ子可、ドラッグまたはメニューで移動）
- Vim キーバインド（任意、`:w` で保存）
- 保存先はブラウザの IndexedDB のみ。サーバーには何も送らない

## 開発

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/ に静的ファイルを出力
```

`dist/` は静的ファイルだけなので、任意の静的ホスティングに置ける（サーバー側の処理は不要）。

## GitHub Pages で公開する

`.github/workflows/deploy.yml` が、`main` への push ごとにビルドして GitHub Pages に公開する。
初回だけ、リポジトリの Settings → Pages → Source を **GitHub Actions** にする。

公開されるのはエディタのプログラムだけで、書いたノートは各自のブラウザの中にしか保存されない。

## 構成

| ファイル | 役割 |
| --- | --- |
| `src/main.ts` | 画面・ファイル操作・ショートカット |
| `src/editor.ts` | CodeMirror の拡張構成、書式コマンド |
| `src/live-preview.ts` | ライブプレビューの装飾（記号の非表示、ウィジェット） |
| `src/markdown-math.ts` | 数式を Markdown パーサに追加する拡張 |
| `src/table.ts` | 表の解析・整形・ツールバー・キー操作 |
| `src/folders.ts` | フォルダ階層をたどる関数 |
| `src/storage.ts` | IndexedDB / localStorage |
