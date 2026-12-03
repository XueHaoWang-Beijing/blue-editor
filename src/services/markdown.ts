// 高保真 Markdown ↔ TipTap/ProseMirror 双向转换层（毫秒级解析与序列化）

import MarkdownIt from 'markdown-it';
import type { JSONContent } from '@tiptap/core';

const mdParser = new MarkdownIt({
  html: false,
  linkify: false,
  breaks: false,
});

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function backtickFence(text: string, minLen: number): string {
  let maxRun = 0;
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return '`'.repeat(Math.max(minLen, maxRun + 1));
}

/**
 * 将 Markdown 转为 TipTap 可直接挂载的语义 HTML
 * 支持：GFM 表格、任务列表、行内/块级数学公式、Callout 提示框、语言代码块
 */
export function markdownToEditorHtml(markdown: string): string {
  const norm = markdown.replace(/\r\n/g, '\n');

  // 1. 先提取代码块与行内代码，保护其中的 $ 不被误识别为数学公式
  const codeSlots: string[] = [];
  const stashCode = (m: string) => {
    codeSlots.push(m);
    return `@@BLUE_CODE_${codeSlots.length - 1}@@`;
  };

  let pre = norm
    .replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, stashCode)
    .replace(/`+[^`\n]+`+/g, stashCode);

  // 2. 提取块级公式 $$...$$ 与行内公式 $...$
  const mathBlocks: string[] = [];
  pre = pre.replace(/(?:^|\n)\$\$\s*\n([\s\S]*?)\n\$\$(?=\n|$)/g, (_m, expr: string) => {
    mathBlocks.push(expr.trim());
    return `\n\n@@BLUE_MATH_BLOCK_${mathBlocks.length - 1}@@\n\n`;
  });

  const mathInlines: string[] = [];
  pre = pre.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (_m, expr: string) => {
    mathInlines.push(expr.trim());
    return `@@BLUE_MATH_INLINE_${mathInlines.length - 1}@@`;
  });

  // 3. 还原受保护的代码，交给 markdown-it 解析
  pre = pre.replace(/@@BLUE_CODE_(\d+)@@/g, (_m, idx) => codeSlots[Number(idx)]);

  let html = mdParser.render(pre);

  // 4. 替换数学公式占位符为自定义节点 HTML
  html = html.replace(/<p>@@BLUE_MATH_BLOCK_(\d+)@@<\/p>/g, (_m, idx) => {
    const latex = mathBlocks[Number(idx)] || '';
    return `<div data-type="math-block" data-latex="${escapeAttr(latex)}"></div>`;
  });
  html = html.replace(/@@BLUE_MATH_BLOCK_(\d+)@@/g, (_m, idx) => {
    const latex = mathBlocks[Number(idx)] || '';
    return `<div data-type="math-block" data-latex="${escapeAttr(latex)}"></div>`;
  });
  html = html.replace(/@@BLUE_MATH_INLINE_(\d+)@@/g, (_m, idx) => {
    const latex = mathInlines[Number(idx)] || '';
    return `<span data-type="math-inline" data-latex="${escapeAttr(latex)}"></span>`;
  });

  // 5. DOM 后处理：识别任务列表与 GitHub/Obsidian 风格 Callout
  const tpl = document.createElement('template');
  tpl.innerHTML = html;

  // 升级任务列表 - [ ] / - [x]
  tpl.content.querySelectorAll('ul').forEach((ul) => {
    const items = [...ul.children].filter((c) => c.tagName === 'LI');
    if (!items.length) return;
    const isTask = items.every((li) => /^\s*\[([ xX])\]\s+/.test(li.textContent || ''));
    if (!isTask) return;
    ul.setAttribute('data-type', 'taskList');
    items.forEach((li) => {
      const m = (li.textContent || '').match(/^\s*\[([ xX])\]\s+/);
      const checked = m ? m[1].toLowerCase() === 'x' : false;
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', checked ? 'true' : 'false');
      // 剥离首个文本节点里的 [ ] / [x]
      const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode();
      if (first && first.nodeValue) {
        first.nodeValue = first.nodeValue.replace(/^\s*\[[ xX]\]\s+/, '');
      }
    });
  });

  // 升级 Callout：> [!NOTE|TIP|WARNING|IMPORTANT]
  tpl.content.querySelectorAll('blockquote').forEach((bq) => {
    const firstP = bq.firstElementChild;
    if (!firstP || firstP.tagName !== 'P') return;
    const raw = firstP.innerHTML;
    const m = raw.match(/^\[!(NOTE|TIP|WARNING|IMPORTANT)\](?:<br\s*\/?>|\s*\n|\s*)/i);
    if (!m) return;
    const kind = m[1].toLowerCase();
    firstP.innerHTML = raw.slice(m[0].length);
    if (!firstP.innerHTML.trim() && bq.children.length > 1) {
      firstP.remove();
    }
    const callout = document.createElement('div');
    callout.setAttribute('data-type', 'callout');
    callout.setAttribute('data-kind', kind);
    callout.innerHTML = bq.innerHTML;
    bq.replaceWith(callout);
  });

  return tpl.innerHTML;
}

// ---------- ProseMirror JSON → 标准 Markdown ----------

function serializeInline(nodes?: JSONContent[]): string {
  if (!nodes || !nodes.length) return '';
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return '  \n';
      if (n.type === 'mathInline') return `$${n.attrs?.latex || ''}$`;
      if (n.type === 'image') {
        const src = n.attrs?.src || '';
        const alt = n.attrs?.alt || '';
        const width = n.attrs?.width;
        if (width) return `![${alt}](${src})`;
        return `![${alt}](${src})`;
      }
      if (n.type !== 'text') return serializeInline(n.content);

      let text = n.text || '';
      const marks = n.marks || [];
      const hasCode = marks.some((m) => m.type === 'code');

      if (hasCode) {
        const fence = backtickFence(text, 1);
        const pad = /^`|`$/.test(text) ? ' ' : '';
        text = `${fence}${pad}${text}${pad}${fence}`;
      }

      for (const mark of marks) {
        if (mark.type === 'code') continue;
        if (mark.type === 'bold') text = `**${text}**`;
        else if (mark.type === 'italic') text = `*${text}*`;
        else if (mark.type === 'strike') text = `~~${text}~~`;
        else if (mark.type === 'link') {
          const href = mark.attrs?.href || '';
          const title = mark.attrs?.title ? ` "${mark.attrs.title}"` : '';
          text = `[${text}](${href}${title})`;
        }
      }
      return text;
    })
    .join('');
}

function serializeTable(node: JSONContent): string {
  const rows = node.content || [];
  if (!rows.length) return '';
  const matrix = rows.map((row) =>
    (row.content || []).map((cell) => {
      const inner = (cell.content || [])
        .map((child) => serializeInline(child.content))
        .join('<br>')
        .replace(/\|/g, '\\|')
        .trim();
      return inner;
    })
  );
  const colCount = Math.max(1, ...matrix.map((r) => r.length));
  const padRow = (r: string[]) => {
    const out = r.slice();
    while (out.length < colCount) out.push('');
    return `| ${out.join(' | ')} |`;
  };
  const header = padRow(matrix[0] || []);
  const divider = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = matrix.slice(1).map(padRow);
  return [header, divider, ...body].join('\n');
}

function serializeBlocks(nodes?: JSONContent[], indent = ''): string {
  if (!nodes || !nodes.length) return '';
  const parts: string[] = [];

  for (const n of nodes) {
    switch (n.type) {
      case 'heading': {
        const lv = Math.min(6, Math.max(1, Number(n.attrs?.level || 1)));
        parts.push(`${'#'.repeat(lv)} ${serializeInline(n.content)}`);
        break;
      }
      case 'paragraph': {
        parts.push(serializeInline(n.content));
        break;
      }
      case 'codeBlock': {
        const lang = n.attrs?.language || '';
        const raw = (n.content || []).map((c) => c.text || '').join('');
        const fence = backtickFence(raw, 3);
        const body = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
        parts.push(`${fence}${lang}\n${body}\n${fence}`);
        break;
      }
      case 'mathBlock': {
        parts.push(`$$\n${n.attrs?.latex || ''}\n$$`);
        break;
      }
      case 'horizontalRule': {
        parts.push('---');
        break;
      }
      case 'image': {
        const alt = n.attrs?.alt || '';
        const src = n.attrs?.src || '';
        parts.push(`![${alt}](${src})`);
        break;
      }
      case 'blockquote': {
        const inner = serializeBlocks(n.content, '').split('\n');
        parts.push(inner.map((line) => (line ? `> ${line}` : '>')).join('\n'));
        break;
      }
      case 'callout': {
        const kind = String(n.attrs?.kind || 'note').toUpperCase();
        const inner = serializeBlocks(n.content, '').split('\n');
        parts.push([`> [!${kind}]`, ...inner.map((line) => (line ? `> ${line}` : '>'))].join('\n'));
        break;
      }
      case 'bulletList': {
        const items = (n.content || []).map((li) => serializeListItem(li, '- ', indent));
        parts.push(items.join('\n'));
        break;
      }
      case 'orderedList': {
        const start = Number(n.attrs?.start || 1);
        const items = (n.content || []).map((li, idx) => serializeListItem(li, `${start + idx}. `, indent));
        parts.push(items.join('\n'));
        break;
      }
      case 'taskList': {
        const items = (n.content || []).map((li) => {
          const mark = li.attrs?.checked ? '- [x] ' : '- [ ] ';
          return serializeListItem(li, mark, indent);
        });
        parts.push(items.join('\n'));
        break;
      }
      case 'table': {
        parts.push(serializeTable(n));
        break;
      }
      default: {
        if (n.content) parts.push(serializeBlocks(n.content, indent));
      }
    }
  }

  return parts.join('\n\n');
}

function serializeListItem(li: JSONContent, prefix: string, indent: string): string {
  const children = li.content || [];
  if (!children.length) return `${indent}${prefix}`;
  const lines: string[] = [];
  children.forEach((child, idx) => {
    if (child.type === 'paragraph') {
      const text = serializeInline(child.content);
      lines.push(idx === 0 ? `${indent}${prefix}${text}` : `${indent}  ${text}`);
    } else if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
      lines.push(serializeBlocks([child], `${indent}  `));
    } else {
      const sub = serializeBlocks([child], '')
        .split('\n')
        .map((l) => `${indent}  ${l}`)
        .join('\n');
      lines.push(idx === 0 ? `${indent}${prefix}\n${sub}` : sub);
    }
  });
  return lines.join('\n');
}

export function editorJsonToMarkdown(doc: JSONContent): string {
  const text = serializeBlocks(doc.content || []);
  return text ? `${text}\n` : '';
}

/** 渲染纯净语义 HTML（供多平台发布/分屏预览/导出 HTML 共用） */
export function markdownToCleanHtml(markdown: string): string {
  return mdParser.render(markdown.replace(/\r\n/g, '\n'));
}
