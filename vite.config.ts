import { defineConfig } from 'vite';

export default defineConfig({
  // どのパスに置いても動くよう相対パスで出力する（GitHub Pages 等の静的ホスティング向け）
  base: './',
  build: { chunkSizeWarningLimit: 1500 },
});
