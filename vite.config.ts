import { defineConfig } from 'vite';

function katexWoff2Only() {
  return {
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform(code: string, id: string) {
      // 只处理 KaTeX 自带的样式，避免改动项目里的其他字体声明
      if (!/[\\/]node_modules[\\/]katex[\\/].*\.css($|\?)/.test(id)) return null;
      // 桌面 WebView 均支持 woff2，删掉 woff 和 ttf 回退源就不会再打包这两类字体
      return {
        code: code.replace(/,\s*url\([^)]*?\.(?:woff|ttf)\)\s+format\(['"](?:woff|truetype)['"]\)/gi, ''),
        map: null,
      };
    },
  };
}

export default defineConfig({
  clearScreen: false,
  plugins: [katexWoff2Only()],
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    target: 'es2022',
    minify: 'esbuild',
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        manualChunks: {
          editor: [
            '@tiptap/core',
            '@tiptap/starter-kit',
            '@tiptap/extension-table',
            '@tiptap/extension-table-row',
            '@tiptap/extension-table-cell',
            '@tiptap/extension-table-header',
            '@tiptap/extension-task-list',
            '@tiptap/extension-task-item',
            '@tiptap/extension-link',
            '@tiptap/extension-image',
            '@tiptap/extension-code-block-lowlight',
          ],
          lowlight: ['lowlight'],
          katex: ['katex'],
          docx: ['docx'],
        },
      },
    },
  },
});
