import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/core';

vi.mock('../bridge', () => ({
  resolveLocalFilePath: vi.fn((src: string) => (src === './local.png' ? '/docs/local.png' : null)),
  bridge: { readImageBase64: vi.fn() },
}));

import { bridge } from '../bridge';
import {
  buildPlatformHtml,
  buildStandaloneHtml,
  exportDocxBytes,
  renderQuoteCard,
} from '../publish';

describe('buildPlatformHtml', () => {
  it('公众号外链转脚注、本地图片移除并注入内联样式', () => {
    const markdown = [
      '# 标题',
      '',
      '正文 [文档](https://example.com) 与 [相对](/docs/guide)。',
      '',
      '![本地](./local.png)，![网络](https://example.com/p.png)',
      '',
      '```js',
      'const a = 1;',
      '  indented',
      '```',
    ].join('\n');

    const result = buildPlatformHtml(markdown, 'wechat', 'blue');

    expect(result.localImgCount).toBe(1);
    expect(result.refCount).toBe(1);
    expect(result.html).toContain('[本地图片，请在后台重新上传]');
    expect(result.html).not.toContain('href="https://example.com"');
    expect(result.html).toContain('[1]');
    expect(result.html).toContain('参考资料');
    expect(result.html).toContain('https://example.com');
    expect(result.html).toContain('font-size: 22px');
    expect(result.html).toContain('rgb(29, 78, 216)');
    expect(result.html).toContain('const a = 1;<br> &nbsp;indented');
    expect(result.html).toContain('<section style="font-family:');
    expect(result.html).not.toContain('class=');
    expect(result.plain).toContain('正文 文档[1] 与 相对。');
  });

  it('知乎与掘金保留原链接且不加公众号主题色', () => {
    const markdown = '# 标题\n\n[文档](https://example.com)';
    for (const platform of ['zhihu', 'juejin'] as const) {
      const result = buildPlatformHtml(markdown, platform, 'simple');
      expect(result.refCount).toBe(0);
      expect(result.html).toContain('href="https://example.com"');
      expect(result.html).not.toContain('参考资料');
      expect(result.html).not.toContain('#1d4ed8');
      expect(result.html).toContain('font-size: 22px');
    }
  });

  it('空文档只有容器和默认主题样式', () => {
    const result = buildPlatformHtml('', 'zhihu', 'tech');
    expect(result.refCount).toBe(0);
    expect(result.localImgCount).toBe(0);
    expect(result.plain).toBe('');
    expect(result.html).toContain('<section style="font-family:');
    expect(result.html).not.toContain('参考资料');
  });
});

describe('buildStandaloneHtml', () => {
  beforeEach(() => {
    vi.mocked(bridge.readImageBase64).mockReset();
  });

  it('内嵌本地图片并转义标题', async () => {
    vi.mocked(bridge.readImageBase64).mockResolvedValue({ mime: 'image/png', base64: 'AAAA' });
    const html = await buildStandaloneHtml(
      '<测试> & "标题"',
      '![本地](./local.png)',
      '/docs/article.md'
    );

    expect(html).toContain('<title>&lt;测试&gt; &amp; &quot;标题&quot;</title>');
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('max-width: 780px');
  });

  it('图片读取失败时保留原引用', async () => {
    vi.mocked(bridge.readImageBase64).mockRejectedValue(new Error('读取失败'));
    const html = await buildStandaloneHtml('标题', '![本地](./local.png)', '/docs/article.md');
    expect(html).toContain('src="./local.png"');
  });
});

describe('renderQuoteCard', () => {
  it('无 2d 上下文时直接返回', () => {
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue(null);
    expect(() => renderQuoteCard(canvas, '金句', '作者', 'porcelain')).not.toThrow();
  });
});

describe('exportDocxBytes', () => {
  it('从 ProseMirror JSON 生成 DOCX 二进制', async () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '文档标题' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '正文' },
            { type: 'text', text: '需要换行', marks: [{ type: 'hardBreak' }] },
          ],
        },
      ],
    };

    const bytes = await exportDocxBytes(doc);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });
});
