import { describe, expect, it, vi } from 'vitest';
import { Editor, Node as TipTapNode } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import {
  applyCnTypographyToEditor,
  countDocumentWords,
  polishCnText,
} from '../typography';

describe('polishCnText', () => {
  it('修正中英文间距、半角标点和术语大小写', () => {
    const result = polishCnText('我用github写Python,顺便说一句:API很好用!');
    expect(result.text).toBe('我用 GitHub 写 Python，顺便说一句：API 很好用！');
    expect(result.count).toBeGreaterThan(0);
  });

  it('裸 URL 中的冒号、字母和斜杠保持不变', () => {
    const url = 'https://example.com/a:b?x=1,y=2';
    expect(polishCnText(`参考 ${url} 说明`).text).toBe(`参考 ${url} 说明`);
    expect(polishCnText('拼接 https://example.com/a:b?x=1,y=2 结束').text).toContain(url);
  });

  it('纯文本函数只保护裸 URL，不解析 Markdown 结构', () => {
    expect(polishCnText('参见 https://example.com/a?x=1,y=2 结束').text).toBe(
      '参见 https://example.com/a?x=1,y=2 结束'
    );
    expect(polishCnText('普通中文').text).toBe('普通中文');
  });

  it('空串与无需修正文本保持原样且计数为零', () => {
    expect(polishCnText('')).toEqual({ text: '', count: 0 });
    expect(polishCnText('已经是正确的中文。')).toEqual({ text: '已经是正确的中文。', count: 0 });
  });
});

const mathInline = TipTapNode.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  parseDOM: [{ tag: 'span[data-type="math-inline"]' }],
  renderDOM: () => ['span', { 'data-type': 'math-inline' }, 0],
});

const mathBlock = TipTapNode.create({
  name: 'mathBlock',
  group: 'block',
  inline: false,
  atom: true,
  parseDOM: [{ tag: 'div[data-type="math-block"]' }],
  renderDOM: () => ['div', { 'data-type': 'math-block' }, 0],
});

describe('applyCnTypographyToEditor', () => {
  it('只修正普通文本，跳过代码块、行内代码、公式和链接', () => {
    const editor = new Editor({
      extensions: [StarterKit, Link, mathInline, mathBlock],
      content: [
        '<p>我用github写Python</p>',
        '<p>代码<code>github,python</code>结束</p>',
        '<pre><code>github,python</code></pre>',
        '<p>公式<span data-type="math-inline"></span>结束</p>',
        '<div data-type="math-block"></div>',
        '<p><a href="https://example.com">github,python</a></p>',
      ].join(''),
    });
    const dispatch = vi.spyOn(editor.view, 'dispatch');

    const count = applyCnTypographyToEditor(editor);

    expect(count).toBeGreaterThan(0);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(editor.state.doc.child(0).textContent).toBe('我用 GitHub 写 Python');
    expect(editor.state.doc.child(1).textContent).toBe('代码github,python结束');
    expect(editor.state.doc.child(2).textContent).toBe('github,python');
    expect(editor.state.doc.child(3).textContent).toBe('公式结束');
    expect(editor.state.doc.child(4).textContent).toBe('github,python');
    editor.destroy();
  });

  it('无需修改时不派发事务', () => {
    const editor = new Editor({
      extensions: [StarterKit, Link, mathInline, mathBlock],
      content: '<p>已经是正确的中文。</p>',
    });
    const dispatch = vi.spyOn(editor.view, 'dispatch');

    expect(applyCnTypographyToEditor(editor)).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
    editor.destroy();
  });
});

describe('countDocumentWords', () => {
  it('统计中文字与英文词并折算阅读分钟', () => {
    expect(countDocumentWords('中文 five words，中文')).toEqual({ chars: 6, minutes: 1 });
    expect(countDocumentWords('   ')).toEqual({ chars: 0, minutes: 1 });
  });
});
