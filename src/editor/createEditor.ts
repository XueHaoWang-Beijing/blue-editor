// 编辑器组装工厂：整合 TipTap 真所见即所得内核、图片自动压缩落盘、专注/打字机模式与大纲提取

import { Editor, type Range } from '@tiptap/core';
import { EditorState, Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import {
  Callout,
  EnhancedCodeBlock,
  MathBlock,
  MathInline,
  RawHtmlBlock,
  ResizableImage,
  SmartClipboard,
} from './extensions';
import { SlashMenuController } from './slash';
import { BubbleToolbarController, TableToolbarController } from './table-bar';
import { bridge } from '../services/bridge';
import { editorJsonToMarkdown, markdownToEditorHtml } from '../services/markdown';

const findHighlightKey = new PluginKey<DecorationSet>('findHighlight');

export interface HeadingItem {
  level: number;
  text: string;
  pos: number;
}

export interface EditorHostOptions {
  element: HTMLElement;
  scrollContainer: HTMLElement;
  slashMenuEl: HTMLElement;
  tableBarEl: HTMLElement;
  bubbleBarEl: HTMLElement;
  getDocPath: () => string | null;
  isTypewriter: () => boolean;
  isFocusMode: () => boolean;
  onChange: () => void;
  onSelectionChange: () => void;
  onOpenAi: (text: string) => void;
  onOpenCard: (text: string) => void;
  onOpenLink: (href: string) => void;
  onToast: (msg: string) => void;
}

/** 将粘贴的大图在客户端压缩为轻量 WebP（小图或 GIF 保持原样） */
async function compressImageIfNeeded(file: File): Promise<{ name: string; bytes: Uint8Array }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  if (file.type === 'image/gif' || file.type === 'image/svg+xml' || raw.byteLength < 180 * 1024) {
    return { name: file.name || 'image.png', bytes: raw };
  }
  try {
    const bmp = await createImageBitmap(file);
    const maxW = 1920;
    const scale = bmp.width > maxW ? maxW / bmp.width : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { name: file.name || 'image.png', bytes: raw };
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.86));
    if (!blob || blob.size >= raw.byteLength) {
      return { name: file.name || 'image.png', bytes: raw };
    }
    const base = (file.name || 'image').replace(/\.[^.]+$/, '');
    return { name: `${base}.webp`, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } catch {
    return { name: file.name || 'image.png', bytes: raw };
  }
}

export function createBlueEditor(opts: EditorHostOptions) {
  let slashCtrl: SlashMenuController;
  let tableCtrl: TableToolbarController;
  let bubbleCtrl: BubbleToolbarController;
  let suppressChange = false;
  // 滚动归位令牌：任何主动滚动都会让它自增，使旧的延后归位立即失效
  let scrollSyncToken = 0;

  const updateFocusBlock = (editor: Editor) => {
    const pm = editor.view.dom;
    pm.querySelectorAll('.is-active-block').forEach((el) => el.classList.remove('is-active-block'));
    if (!opts.isFocusMode()) return;
    const { from } = editor.state.selection;
    const $pos = editor.state.doc.resolve(from);
    if ($pos.depth < 1) return;
    const topPos = $pos.before(1);
    const domNode = editor.view.nodeDOM(topPos);
    if (domNode instanceof HTMLElement) {
      domNode.classList.add('is-active-block');
    }
  };

  const syncTypewriterScroll = (editor: Editor) => {
    if (suppressChange || !opts.isTypewriter()) return;
    const { from } = editor.state.selection;
    try {
      const coords = editor.view.coordsAtPos(from);
      const box = opts.scrollContainer.getBoundingClientRect();
      const targetY = box.top + box.height * 0.45;
      const delta = coords.top - targetY;
      if (Math.abs(delta) > 24) {
        opts.scrollContainer.scrollBy({ top: delta, behavior: 'smooth' });
      }
    } catch {
      // 忽略离屏坐标异常
    }
  };

  const handleImageFiles = async (editor: Editor, files: File[]) => {
    const docPath = opts.getDocPath();
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      const { name, bytes } = await compressImageIfNeeded(f);
      let src = '';
      if (docPath) {
        try {
          src = await bridge.saveAsset(docPath, name, bytes);
        } catch (err) {
          opts.onToast(`保存图片失败: ${err}`);
          continue;
        }
      } else {
        // 未保存文档先转为 data URL，保存后可继续使用
        const blob = new Blob([bytes as unknown as BlobPart], { type: name.endsWith('.webp') ? 'image/webp' : f.type });
        src = await new Promise<string>((res) => {
          const reader = new FileReader();
          reader.onload = () => res(String(reader.result || ''));
          reader.readAsDataURL(blob);
        });
      }
      editor.chain().focus().setImage({ src, alt: name }).run();
    }
  };

  const editor = new Editor({
    element: opts.element,
    extensions: [
      StarterKit.configure({
        codeBlock: false,
      }),
      EnhancedCodeBlock,
      Link.configure({
        openOnClick: false,
        autolink: true,
      }),
      Placeholder.configure({
        placeholder: '开始写作，或输入 / 快速插入标题、代码块、表格、公式与提示框…',
      }),
      Table.configure({
        resizable: false,
      }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      ResizableImage.configure({
        inline: false,
        getDocPath: opts.getDocPath,
      }),
      MathInline,
      MathBlock,
      RawHtmlBlock.configure({
        getDocPath: opts.getDocPath,
        onOpenLink: opts.onOpenLink,
      }),
      Callout,
      SmartClipboard,
    ],
    editorProps: {
      handleKeyDown(_view, event) {
        if (slashCtrl?.handleKeyDown(event)) return true;
        // 代码块内按 Tab 插入两个空格，不再切走焦点
        if (event.key === 'Tab' && editor.isActive('codeBlock')) {
          event.preventDefault();
          editor.commands.insertContent('  ');
          return true;
        }
        return false;
      },
      handleClick(_view, _pos, event) {
        const target = event.target as HTMLElement | null;
        const a = target?.closest('a');
        if (a && (event.ctrlKey || event.metaKey || !editor.isEditable)) {
          event.preventDefault();
          const href = a.getAttribute('href') || '';
          if (href) opts.onOpenLink(href);
          return true;
        }
        return false;
      },
      handlePaste(_view, event) {
        const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (files.length) {
          event.preventDefault();
          void handleImageFiles(editor, files);
          return true;
        }
        return false;
      },
      handleDrop(_view, event) {
        const files = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (files.length) {
          event.preventDefault();
          void handleImageFiles(editor, files);
          return true;
        }
        return false;
      },
    },
    onUpdate({ editor: ed }) {
      slashCtrl?.update();
      tableCtrl?.update();
      bubbleCtrl?.update();
      updateFocusBlock(ed);
      syncTypewriterScroll(ed);
      if (!suppressChange) opts.onChange();
    },
    onSelectionUpdate({ editor: ed }) {
      slashCtrl?.update();
      tableCtrl?.update();
      bubbleCtrl?.update();
      updateFocusBlock(ed);
      syncTypewriterScroll(ed);
      opts.onSelectionChange();
    },
    onBlur() {
      setTimeout(() => {
        slashCtrl?.close();
        bubbleCtrl?.hide();
      }, 160);
    },
  });

  editor.registerPlugin(new Plugin({
    key: findHighlightKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, previous) {
        const hit: Range | null | undefined = tr.getMeta(findHighlightKey);
        if (hit) return DecorationSet.create(tr.doc, [Decoration.inline(hit.from, hit.to, { class: 'find-match' })]);
        return hit === null || tr.docChanged ? DecorationSet.empty : previous;
      },
    },
    props: { decorations: (state) => findHighlightKey.getState(state) },
  }));

  slashCtrl = new SlashMenuController(opts.slashMenuEl, editor);
  tableCtrl = new TableToolbarController(opts.tableBarEl, editor);
  bubbleCtrl = new BubbleToolbarController(opts.bubbleBarEl, editor, {
    onAi: opts.onOpenAi,
    onCard: opts.onOpenCard,
  });

  opts.scrollContainer.addEventListener('scroll', () => {
    tableCtrl.update();
    bubbleCtrl.hide();
    slashCtrl.close();
  });
  opts.scrollContainer.addEventListener('wheel', () => {
    scrollSyncToken += 1;
  }, { passive: true });
  opts.scrollContainer.addEventListener('mousedown', () => {
    scrollSyncToken += 1;
  });

  return {
    editor,
    /** 毫秒级载入 Markdown 并重置撤销栈，返回耗时(ms) */
    setMarkdown(md: string, targetScrollTop = 0): number {
      const t0 = performance.now();
      suppressChange = true;
      try {
        const html = markdownToEditorHtml(md);
        editor.commands.setContent(html, false);
        // 载入新文档后重置历史撤销栈，防止切标签或首次排版修正 Ctrl+Z 串回旧文档
        const fresh = EditorState.create({
          doc: editor.state.doc,
          selection: Selection.atStart(editor.state.doc),
          plugins: editor.state.plugins,
        });
        editor.view.updateState(fresh);
      } finally {
        suppressChange = false;
      }
      const safeTop = Math.max(0, targetScrollTop);
      opts.scrollContainer.scrollTop = safeTop;
      const token = ++scrollSyncToken;
      updateFocusBlock(editor);
      // 等字体/表格/代码块布局完成后再校正一次，期间用户一旦滚动即放弃
      requestAnimationFrame(() => {
        if (token === scrollSyncToken) opts.scrollContainer.scrollTop = safeTop;
      });
      return Math.round((performance.now() - t0) * 10) / 10;
    },
    getMarkdown(): string {
      return editorJsonToMarkdown(editor.getJSON());
    },
    getHeadings(): HeadingItem[] {
      const out: HeadingItem[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading') {
          const text = node.textContent.trim();
          if (text) out.push({ level: Number(node.attrs.level || 1), text, pos });
        }
      });
      return out;
    },
    showFindMatch(hit: Range | null): void {
      scrollSyncToken += 1;
      editor.view.dispatch(editor.state.tr.setMeta(findHighlightKey, hit));
      if (hit) editor.view.dom.querySelector('.find-match')?.scrollIntoView({ block: 'center', inline: 'nearest' });
    },
    scrollToPos(pos: number): void {
      scrollSyncToken += 1;
      editor.chain().focus().setTextSelection(Math.min(pos + 1, editor.state.doc.content.size)).run();
      try {
        const domAt = editor.view.domAtPos(Math.min(pos + 1, editor.state.doc.content.size));
        const el = domAt.node.nodeType === 1 ? (domAt.node as HTMLElement) : domAt.node.parentElement;
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        // 忽略边界定位异常
      }
    },
    refreshFocusBlock(): void {
      updateFocusBlock(editor);
    },
  };
}
