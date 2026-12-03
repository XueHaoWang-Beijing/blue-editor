// 斜杠块命令菜单（/）：支持中文、英文、拼音快速检索与全键盘导航

import type { Editor } from '@tiptap/core';

interface SlashItem {
  id: string;
  icon: string;
  title: string;
  desc: string;
  keywords: string;
  run: (editor: Editor) => void;
}

const SLASH_ITEMS: SlashItem[] = [
  {
    id: 'h1',
    icon: 'H1',
    title: '一级标题',
    desc: '章节大标题',
    keywords: 'h1 heading title 一级标题 biaoti',
    run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: 'h2',
    icon: 'H2',
    title: '二级标题',
    desc: '主要小节标题',
    keywords: 'h2 heading 二级标题 xiaojie',
    run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: 'h3',
    icon: 'H3',
    title: '三级标题',
    desc: '细分子标题',
    keywords: 'h3 heading 三级标题',
    run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    id: 'code',
    icon: '</>',
    title: '代码块',
    desc: '带高亮与一键纯代码复制',
    keywords: 'code block 代码块 daima',
    run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: 'table',
    icon: '⊞',
    title: '表格',
    desc: '3×3 所见即所得表格',
    keywords: 'table 表格 biaoge',
    run: (ed) => ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'callout',
    icon: '!',
    title: '提示框 Callout',
    desc: '高亮要点/警告/技巧',
    keywords: 'callout tip note warning 提示框 tishi',
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({ type: 'callout', attrs: { kind: 'tip' }, content: [{ type: 'paragraph' }] })
        .run(),
  },
  {
    id: 'task',
    icon: '☑',
    title: '任务清单',
    desc: '可勾选的待办列表',
    keywords: 'task todo checklist 任务 daiban',
    run: (ed) => ed.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'quote',
    icon: '❝',
    title: '引用块',
    desc: '引言或摘录',
    keywords: 'quote blockquote 引用 yinyong',
    run: (ed) => ed.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'math',
    icon: '∑',
    title: '数学公式块',
    desc: 'KaTeX 独立公式',
    keywords: 'math latex formula 公式 gongshi',
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: 'mathBlock',
          attrs: { latex: 'E = mc^2' },
        })
        .run(),
  },
  {
    id: 'hr',
    icon: '—',
    title: '分割线',
    desc: '水平分隔内容',
    keywords: 'hr divider line 分割线 fengexian',
    run: (ed) => ed.chain().focus().setHorizontalRule().run(),
  },
];

export class SlashMenuController {
  private el: HTMLElement;
  private editor: Editor;
  private active = false;
  private range: { from: number; to: number } | null = null;
  private filtered: SlashItem[] = SLASH_ITEMS;
  private selected = 0;

  constructor(menuEl: HTMLElement, editor: Editor) {
    this.el = menuEl;
    this.editor = editor;
  }

  public isOpen(): boolean {
    return this.active;
  }

  public close(): void {
    this.active = false;
    this.range = null;
    this.el.classList.add('hidden');
  }

  public update(): void {
    const { state, view } = this.editor;
    const { selection } = state;
    if (!selection.empty) {
      this.close();
      return;
    }
    const $pos = selection.$from;
    if ($pos.parent.type.name !== 'paragraph') {
      this.close();
      return;
    }
    const textBefore = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '\ufffc');
    const match = textBefore.match(/(?:^|\s)\/([^\s/]{0,20})$/);
    if (!match) {
      this.close();
      return;
    }
    const query = match[1].toLowerCase();
    const slashLen = match[1].length + 1;
    const from = selection.from - slashLen;
    const to = selection.from;

    const list = query
      ? SLASH_ITEMS.filter(
          (i) => i.title.toLowerCase().includes(query) || i.keywords.toLowerCase().includes(query)
        )
      : SLASH_ITEMS;

    if (!list.length) {
      this.close();
      return;
    }

    this.active = true;
    this.range = { from, to };
    this.filtered = list;
    this.selected = Math.min(this.selected, list.length - 1);
    this.render();

    const coords = view.coordsAtPos(selection.from);
    const left = Math.min(coords.left, window.innerWidth - 264);
    const top = Math.min(coords.bottom + 6, window.innerHeight - 320);
    this.el.style.left = `${Math.max(10, left)}px`;
    this.el.style.top = `${Math.max(46, top)}px`;
    this.el.classList.remove('hidden');
  }

  public handleKeyDown(event: KeyboardEvent): boolean {
    if (!this.active) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.selected = (this.selected + 1) % this.filtered.length;
      this.render();
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.selected = (this.selected - 1 + this.filtered.length) % this.filtered.length;
      this.render();
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      this.apply(this.filtered[this.selected]);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return true;
    }
    return false;
  }

  private apply(item?: SlashItem): void {
    if (!item || !this.range) return;
    const { from, to } = this.range;
    this.close();
    this.editor.chain().focus().deleteRange({ from, to }).run();
    item.run(this.editor);
  }

  private render(): void {
    this.el.innerHTML = '';
    this.filtered.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = `slash-item${idx === this.selected ? ' sel' : ''}`;
      row.setAttribute('role', 'option');
      row.innerHTML = `
        <span class="slash-icon">${item.icon}</span>
        <span class="slash-meta">
          <div class="slash-title">${item.title}</div>
          <div class="slash-desc">${item.desc}</div>
        </span>`;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.apply(item);
      });
      this.el.appendChild(row);
    });
  }
}
