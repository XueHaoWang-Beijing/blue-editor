// 所见即所得表格悬浮条 + 选区快捷气泡条（支持触发 AI 润色 / 金句卡片）

import type { Editor } from '@tiptap/core';

export class TableToolbarController {
  private el: HTMLElement;
  private editor: Editor;

  constructor(barEl: HTMLElement, editor: Editor) {
    this.el = barEl;
    this.editor = editor;
    this.build();
  }

  private build(): void {
    const actions: Array<{ label: string; title: string; danger?: boolean; run: () => void }> = [
      { label: '+上行', title: '在上方插入行', run: () => this.editor.chain().focus().addRowBefore().run() },
      { label: '+下行', title: '在下方插入行', run: () => this.editor.chain().focus().addRowAfter().run() },
      { label: '+左列', title: '在左侧插入列', run: () => this.editor.chain().focus().addColumnBefore().run() },
      { label: '+右列', title: '在右侧插入列', run: () => this.editor.chain().focus().addColumnAfter().run() },
      { label: '删行', title: '删除当前行', danger: true, run: () => this.editor.chain().focus().deleteRow().run() },
      { label: '删列', title: '删除当前列', danger: true, run: () => this.editor.chain().focus().deleteColumn().run() },
      { label: '删表', title: '删除整个表格', danger: true, run: () => this.editor.chain().focus().deleteTable().run() },
    ];
    this.el.innerHTML = '';
    for (const a of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = a.label;
      btn.title = a.title;
      if (a.danger) btn.className = 'danger';
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        a.run();
      });
      this.el.appendChild(btn);
    }
  }

  public update(): void {
    if (!this.editor.isActive('table')) {
      this.el.classList.add('hidden');
      return;
    }
    const { from } = this.editor.state.selection;
    const domAt = this.editor.view.domAtPos(from);
    const node = domAt.node.nodeType === 1 ? (domAt.node as HTMLElement) : domAt.node.parentElement;
    const table = node?.closest('table');
    if (!table) {
      this.el.classList.add('hidden');
      return;
    }
    const rect = table.getBoundingClientRect();
    const top = Math.max(46, rect.top - 38);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - 360));
    this.el.style.top = `${top}px`;
    this.el.style.left = `${left}px`;
    this.el.classList.remove('hidden');
  }

  public hide(): void {
    this.el.classList.add('hidden');
  }
}

export class BubbleToolbarController {
  private el: HTMLElement;
  private editor: Editor;

  constructor(
    barEl: HTMLElement,
    editor: Editor,
    callbacks: { onAi: (text: string) => void; onCard: (text: string) => void }
  ) {
    this.el = barEl;
    this.editor = editor;
    this.el.innerHTML = '';
    const items: Array<{ label: string; title: string; run: () => void }> = [
      { label: 'B', title: '加粗 (Ctrl+B)', run: () => this.editor.chain().focus().toggleBold().run() },
      { label: 'I', title: '斜体 (Ctrl+I)', run: () => this.editor.chain().focus().toggleItalic().run() },
      { label: 'S', title: '删除线', run: () => this.editor.chain().focus().toggleStrike().run() },
      { label: '代码', title: '行内代码', run: () => this.editor.chain().focus().toggleCode().run() },
      {
        label: '链接',
        title: '插入链接',
        run: () => {
          const url = window.prompt('输入链接地址：', 'https://');
          if (url) this.editor.chain().focus().setLink({ href: url }).run();
        },
      },
      {
        label: '金句卡',
        title: '用选中文字生成分享卡片',
        run: () => {
          const { from, to } = this.editor.state.selection;
          callbacks.onCard(this.editor.state.doc.textBetween(from, to, '\n'));
        },
      },
      /* 暂隐藏选区 AI 润色入口，后续优化后再开放
      {
        label: 'AI 润色',
        title: 'AI 写作副驾（Alt+A）',
        run: () => {
          const { from, to } = this.editor.state.selection;
          callbacks.onAi(this.editor.state.doc.textBetween(from, to, '\n'));
        },
      },
      */
    ];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.title = item.title;
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        item.run();
        this.hide();
      });
      this.el.appendChild(btn);
    }
  }

  public update(): void {
    const { state, view } = this.editor;
    const { from, to, empty } = state.selection;
    if (empty || this.editor.isActive('codeBlock') || this.editor.isActive('table')) {
      this.hide();
      return;
    }
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to);
    const midX = (start.left + end.left) / 2;
    const top = Math.max(46, Math.min(start.top, end.top) - 42);
    const left = Math.max(12, Math.min(midX - 150, window.innerWidth - 330));
    this.el.style.top = `${top}px`;
    this.el.style.left = `${left}px`;
    this.el.classList.remove('hidden');
  }

  public hide(): void {
    this.el.classList.add('hidden');
  }
}
