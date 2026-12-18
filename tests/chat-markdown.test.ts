import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMarkdown } from '../apps/web/src/ChatMarkdown.tsx';

const render = (text: string) => renderToStaticMarkup(createElement(ChatMarkdown, {text}));

test('对话保留中文、列表、代码、表格和可读的链接', () => {
  const html = render('## 两处调整\n\n- **比例**\n- 保留 `A & B`\n\n|国旗|高宽比|\n|---|---|\n|中国|2:3|\n\n~~~js\nx < 4\n~~~\n\n[参考](https://example.org/docs)');
  for (const expected of ['<h4>两处调整</h4>', '<li><strong>比例</strong>', '<code>A &amp; B</code>', '<table>', '<td>中国</td>', '<pre><code>x &lt; 4', 'rel="noopener noreferrer"']) {
    assert.ok(html.includes(expected), html);
  }
});

test('不执行原始 HTML，不自动加载外链图片，拒绝脚本、文件和本地协议链接', () => {
  const html = render('<img src=x onerror=alert(1)>\n\n[不可信](javascript:alert(1)) [文件](file:///etc/a) [路径](/api)\n\n![参考图](https://example.org/image.png)\n\n<script>test</script>');
  assert.doesNotMatch(html, /<(script|img|iframe)|href="(javascript|file|data|\/)/i);
  assert.match(html, /&lt;img/);
  assert.match(html, /参考图/);
});


test('长提案编号及评分不干扰正文，保留原文和用户明确标出的代码', () => {
  const text = '已核验（calibratedScore: 92, hardCheck 通过），提交待审（proposal_0123456789abcdef，状态 pending）。';
  const html = render(text);
  assert.ok(html.includes('<p>已核验，提交待审。</p>'));
  assert.ok(html.includes('<summary>查看原始回复</summary>'));
  assert.ok(html.includes(text));
  assert.ok(!render('`（proposal_0123456789abcdef）`').includes('<details'));
});
