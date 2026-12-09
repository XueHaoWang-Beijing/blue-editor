import { describe, expect, it, vi } from 'vitest';
import { sanitizeSafeHtml } from '../htmlSanitizer';

describe('sanitizeSafeHtml', () => {
  it('移除脚本、iframe 等危险子树及其内容', () => {
    const html = sanitizeSafeHtml(
      '<p>保留</p><script>alert(1)</script><iframe src="https://example.com"></iframe>' +
        '<object data="x"></object><svg onload="alert(2)"></svg><style>p{color:red}</style>'
    );
    expect(html).toContain('<p>保留</p>');
    expect(html).not.toMatch(/<script|<iframe|<object|<svg|<style/i);
    expect(html).not.toContain('alert(');
  });

  it('移除事件属性、style 与其他非白名单属性', () => {
    const html = sanitizeSafeHtml(
      '<div class="x" data-secret="1" style="color:red"><img src="a.png" onerror="alert(1)" onclick="alert(2)"></div>'
    );
    expect(html).not.toContain('class=');
    expect(html).not.toContain('data-secret');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
    expect(html).toContain('src="a.png"');
  });

  it('拦截危险链接协议与混淆写法', () => {
    const html = sanitizeSafeHtml(
      '<a href="javascript:alert(1)">js</a>' +
        '<a href="java\nscript:alert(2)">混淆</a>' +
        '<a href="vbscript:msgbox(1)">vbs</a>' +
        '<a href="data:text/html;base64,xxx">data</a>' +
        '<a href="https://example.com">安全</a>' +
        '<a href="#section">锚点</a>' +
        '<a href="/docs/guide">相对路径</a>'
    );
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('href="#section"');
    expect(html).toContain('href="/docs/guide"');
    expect(html).not.toMatch(/javascript|vbscript|data:text/i);
  });

  it('图片仅放行安全来源，并支持自定义地址解析', () => {
    const html = sanitizeSafeHtml(
      '<img src="javascript:alert(1)">' +
        '<img src="vbscript:msgbox(1)">' +
        '<img src="data:image/svg+xml;base64,xxx">' +
        '<img src="data:text/html;base64,xxx">' +
        '<img src="data:image/png;base64,AAAA" alt="图">' +
        '<img src="images/a.png">',
      { resolveImgSrc: (src) => (src.startsWith('images/') ? `asset:///docs/${src}` : src) }
    );
    expect(html).not.toMatch(/src="(javascript|vbscript|data:image\/svg|data:text\/html)/i);
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('src="asset:///docs/images/a.png"');
    expect(html).toContain('alt="图"');
  });

  it('合理控制及时调整 target 和 rel，未知安全标签解包保留文字', () => {
    const html = sanitizeSafeHtml(
      '<h2 style="color:red">小标题</h2>' +
        '<ul><li>列表</li></ul>' +
        '<table border="1"><tbody><tr><td colspan="2">单元格</td></tr></tbody></table>' +
        '<details open><summary>摘要</summary>正文</details>' +
        '<a href="https://example.com" target="_blank">外链</a>' +
        '<a href="https://example.com" target="frame">非法目标</a>' +
        '<custom-widget>保留文字</custom-widget>'
    );
    expect(html).toContain('<h2>小标题</h2>');
    expect(html).toContain('<li>列表</li>');
    expect(html).toContain('colspan="2"');
    expect(html).toContain('open=""');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain('target="frame"');
    expect(html).toContain('保留文字');
    expect(html).not.toContain('custom-widget');
  });

  it('空串保持为空，注释节点被移除', () => {
    expect(sanitizeSafeHtml('')).toBe('');
    expect(sanitizeSafeHtml('<p>保留</p><!-- 注释 -->')).not.toContain('注释');
  });
});
