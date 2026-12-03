// 定制 ProseMirror / TipTap 扩展：KaTeX 行内/块级公式、Callout 提示框、增强代码块、可拖拽缩放图片、Typora 级剪贴板

import { Extension, Node, mergeAttributes, nodeInputRule } from '@tiptap/core';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Image, { type ImageOptions } from '@tiptap/extension-image';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { DOMSerializer } from '@tiptap/pm/model';
import { common, createLowlight } from 'lowlight';
import katex from 'katex';
import { resolveImageDisplaySrc } from '../services/bridge';

export const lowlight = createLowlight(common);

const CODE_LANGS = [
  '', 'javascript', 'typescript', 'python', 'bash', 'yaml', 'json',
  'html', 'css', 'rust', 'go', 'java', 'c', 'cpp', 'sql', 'markdown', 'plaintext',
];

function renderLatex(el: HTMLElement, latex: string, displayMode: boolean) {
  try {
    katex.render(latex || (displayMode ? 'E = mc^2' : 'x'), el, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    el.textContent = latex;
  }
}

/** 行内数学公式：$E=mc^2$ 所见即所得，点击原地编辑 */
export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      latex: {
        default: 'E = mc^2',
        parseHTML: (el) => el.getAttribute('data-latex') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-type': 'math-inline', 'data-latex': attrs.latex }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="math-inline"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'math-inline' })];
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: /(?<!\$)\$([^$\n]+)\$$/,
        type: this.type,
        getAttributes: (m) => ({ latex: m[1].trim() }),
      }),
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('span');
      dom.className = 'math-inline';
      dom.contentEditable = 'false';
      dom.title = '点击编辑行内公式';
      let currentLatex = String(node.attrs.latex || '');
      renderLatex(dom, currentLatex, false);

      dom.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = window.prompt('编辑行内 LaTeX 公式：', currentLatex);
        if (next === null) return;
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null) return;
        const trimmed = next.trim();
        if (!trimmed) {
          editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
        } else {
          editor.view.dispatch(
            editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex: trimmed })
          );
        }
      });

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'mathInline') return false;
          currentLatex = String(updatedNode.attrs.latex || '');
          renderLatex(dom, currentLatex, false);
          return true;
        },
      };
    };
  },
});

/** 块级数学公式：$$...$$ 所见即所得，点击原地编辑 */
export const MathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      latex: {
        default: '\\int_{-\\infty}^{+\\infty} e^{-x^2} dx = \\sqrt{\\pi}',
        parseHTML: (el) => el.getAttribute('data-latex') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-type': 'math-block', 'data-latex': attrs.latex }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="math-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { class: 'math-block' })];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('div');
      dom.className = 'math-block';
      dom.contentEditable = 'false';
      dom.title = '点击编辑块级公式';
      let currentLatex = String(node.attrs.latex || '');
      renderLatex(dom, currentLatex, true);

      dom.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = window.prompt('编辑块级 LaTeX 公式：', currentLatex);
        if (next === null) return;
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex: next.trim() })
        );
      });

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'mathBlock') return false;
          currentLatex = String(updatedNode.attrs.latex || '');
          renderLatex(dom, currentLatex, true);
          return true;
        },
      };
    };
  },
});

const CALLOUT_LABELS: Record<string, string> = {
  note: '说明 NOTE',
  tip: '技巧 TIP',
  warning: '注意 WARNING',
  important: '重点 IMPORTANT',
};
const CALLOUT_ORDER = ['note', 'tip', 'warning', 'important'];

/** 精美 Callout 提示框（对应 Markdown `> [!TIP]` 等语法） */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      kind: {
        default: 'tip',
        parseHTML: (el) => (el.getAttribute('data-kind') || 'note').toLowerCase(),
        renderHTML: (attrs) => ({ 'data-type': 'callout', 'data-kind': attrs.kind }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { class: 'callout-box' }), 0];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('div');
      dom.className = 'callout-box';
      let kind = String(node.attrs.kind || 'tip');
      dom.dataset.kind = kind;

      const head = document.createElement('div');
      head.className = 'callout-head';
      head.contentEditable = 'false';
      head.title = '点击切换提示框类型';
      head.style.cursor = 'pointer';
      head.textContent = CALLOUT_LABELS[kind] || CALLOUT_LABELS.note;
      head.addEventListener('click', () => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null) return;
        const nextKind = CALLOUT_ORDER[(CALLOUT_ORDER.indexOf(kind) + 1) % CALLOUT_ORDER.length];
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, kind: nextKind })
        );
      });

      const contentDOM = document.createElement('div');
      dom.append(head, contentDOM);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type.name !== 'callout') return false;
          kind = String(updatedNode.attrs.kind || 'note');
          dom.dataset.kind = kind;
          head.textContent = CALLOUT_LABELS[kind] || CALLOUT_LABELS.note;
          return true;
        },
      };
    };
  },
});

/** 增强代码块：轻量 lowlight 语法高亮 + 顶栏语言切换 + 永远复制干净纯代码的一键复制按钮 */
export const EnhancedCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;

      const dom = document.createElement('div');
      dom.className = 'code-block-wrap';

      const head = document.createElement('div');
      head.className = 'code-block-head';
      head.contentEditable = 'false';

      const select = document.createElement('select');
      select.className = 'code-lang-select';
      select.setAttribute('aria-label', '代码语言');
      const curLang = String(node.attrs.language || '');
      const langs = CODE_LANGS.includes(curLang) ? CODE_LANGS : [curLang, ...CODE_LANGS];
      for (const l of langs) {
        const opt = document.createElement('option');
        opt.value = l;
        opt.textContent = l || 'plain text';
        select.appendChild(opt);
      }
      select.value = curLang;
      select.addEventListener('change', () => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, language: select.value })
        );
      });

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'code-copy-btn';
      copyBtn.textContent = '复制';
      let resetTimer: number | undefined;
      copyBtn.addEventListener('mousedown', (e) => e.preventDefault());
      copyBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const codeText = currentNode.textContent.replace(/\n$/, '');
        try {
          await navigator.clipboard.writeText(codeText);
          copyBtn.textContent = '已复制';
        } catch {
          copyBtn.textContent = '复制失败';
        }
        window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          copyBtn.textContent = '复制';
        }, 1600);
      });

      head.append(select, copyBtn);

      const pre = document.createElement('pre');
      const code = document.createElement('code');
      pre.appendChild(code);
      dom.append(head, pre);

      return {
        dom,
        contentDOM: code,
        update(updatedNode) {
          if (updatedNode.type.name !== 'codeBlock') return false;
          currentNode = updatedNode;
          const nextLang = String(updatedNode.attrs.language || '');
          if (select.value !== nextLang) {
            if (![...select.options].some((o) => o.value === nextLang)) {
              const opt = document.createElement('option');
              opt.value = nextLang;
              opt.textContent = nextLang || 'plain text';
              select.appendChild(opt);
            }
            select.value = nextLang;
          }
          return true;
        },
        destroy() {
          window.clearTimeout(resetTimer);
        },
      };
    };
  },
}).configure({ lowlight });

/** 可拖拽缩放图片（支持本地相对路径解析 + 右下角拖动实时调宽） */
export const ResizableImage = Image.extend<ImageOptions & { getDocPath?: () => string | null }>({
  addOptions() {
    return {
      ...this.parent?.(),
      getDocPath: (): string | null => null,
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => el.getAttribute('width') || el.style.width || null,
        renderHTML: (attrs) => (attrs.width ? { width: attrs.width } : {}),
      },
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      const wrap = document.createElement('span');
      wrap.className = 'resizable-img-wrap';
      wrap.contentEditable = 'false';

      const img = document.createElement('img');
      const applySrc = (n: typeof node) => {
        const rawSrc = String(n.attrs.src || '');
        const docPath = this.options.getDocPath?.() ?? null;
        img.src = resolveImageDisplaySrc(rawSrc, docPath);
        img.alt = String(n.attrs.alt || '');
        if (n.attrs.width) img.style.width = `${parseInt(String(n.attrs.width), 10)}px`;
        else img.style.width = '';
      };
      applySrc(node);

      const handle = document.createElement('span');
      handle.className = 'img-resize-handle';
      handle.title = '拖动缩放图片宽度';

      handle.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startW = img.getBoundingClientRect().width || 320;
        let finalW = Math.round(startW);

        const onMove = (mv: MouseEvent) => {
          finalW = Math.max(80, Math.min(760, Math.round(startW + (mv.clientX - startX))));
          img.style.width = `${finalW}px`;
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          const pos = typeof getPos === 'function' ? getPos() : null;
          if (pos !== null) {
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, width: String(finalW) })
            );
          }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });

      wrap.append(img, handle);

      return {
        dom: wrap,
        update(updatedNode) {
          if (updatedNode.type.name !== 'image') return false;
          currentNode = updatedNode;
          applySrc(updatedNode);
          return true;
        },
      };
    };
  },
});

/**
 * Typora 级多格式剪贴板插件：
 * - 代码块内 / 行内代码内：只输出干净纯文本（text/html 置空，绝不包反引号）
 * - 正文 / 富文本选区：text/plain 输出无 Markdown 符号的干净纯文本，text/html 输出语义 HTML
 */
export const TyporaClipboard = Extension.create({
  name: 'typoraClipboard',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('typoraClipboard'),
        props: {
          handleDOMEvents: {
            copy(view, event) {
              const { state } = view;
              const { from, to, empty } = state.selection;
              if (empty || !event.clipboardData) return false;

              const $from = state.doc.resolve(from);
              const $to = state.doc.resolve(to);

              // 1. 选区完全落在同一个代码块内 → 仅写纯代码文本
              if ($from.parent.type.name === 'codeBlock' && $from.sameParent($to)) {
                const text = state.doc.textBetween(from, to, '\n', '\n');
                event.clipboardData.setData('text/plain', text);
                event.clipboardData.setData('text/html', '');
                event.preventDefault();
                return true;
              }

              // 2. 选区完全落在行内代码 mark 内 → 仅写纯文本，不加反引号
              const codeMark = state.schema.marks.code;
              if (codeMark && state.doc.rangeHasMark(from, to, codeMark) && $from.sameParent($to)) {
                let allCode = true;
                state.doc.nodesBetween(from, to, (n) => {
                  if (n.isText && !codeMark.isInSet(n.marks)) allCode = false;
                });
                if (allCode) {
                  const text = state.doc.textBetween(from, to, '\n', '\n');
                  event.clipboardData.setData('text/plain', text);
                  event.clipboardData.setData('text/html', '');
                  event.preventDefault();
                  return true;
                }
              }

              // 3. 普通富文本 / 跨块选区 → 干净纯文本 + 语义 HTML
              const slice = state.selection.content();
              const serializer = DOMSerializer.fromSchema(state.schema);
              const box = document.createElement('div');
              box.appendChild(serializer.serializeFragment(slice.content));
              const html = box.innerHTML;
              const plain = state.doc.textBetween(from, to, '\n\n', '\n');
              event.clipboardData.setData('text/plain', plain);
              event.clipboardData.setData('text/html', html);
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});
