import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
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
            'lowlight',
          ],
          katex: ['katex'],
          docx: ['docx'],
        },
      },
    },
  },
});
