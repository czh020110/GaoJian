import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {parseHTML} from 'linkedom';
import ts from 'typescript';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX},
  }).outputText;
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => {
    const resolved = specifier.startsWith('.')
      ? moduleUrl(path.resolve(path.dirname(filename), specifier + (path.extname(specifier) ? '' : '.tsx')))
      : import.meta.resolve(specifier);
    return prefix + JSON.stringify(resolved);
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}
const {default: AgentMarkdown} = await import(moduleUrl('app/agent-markdown.tsx'));
const render = text => parseHTML(renderToStaticMarkup(createElement(AgentMarkdown, {text}))).document;
const markdown = [
  '## 修改说明', '', '**重点**与*解释*，包含 `inline_code` 和 ~~旧文字~~。', '',
  '1. 第一项', '2. 第二项', '   - 子项', '', '- [x] 已核对', '- [ ] 待核对', '',
  '> 保留依据。', '',
  '| 段落 | 状态 |', '| :--- | ---: |', '| Introduction | Ready |', '',
  '```latex', '\\section{Introduction}', 'A < B & C.', '```', '',
  '行内公式 $x^2 + y^2$。', '', '$$', 'E = mc^2', '$$', '',
  '[文档](https://example.com/docs) 与注释[^one]。', '', '[^one]: 参考说明。',
].join('\n');
const doc = render(markdown);
assert.equal(doc.querySelector('h2').textContent, '修改说明');
assert.equal(doc.querySelector('strong').textContent, '重点');
assert.equal(doc.querySelector('em').textContent, '解释');
assert.equal(doc.querySelector('p code').textContent, 'inline_code');
assert.equal(doc.querySelector('del').textContent, '旧文字');
assert.equal(doc.querySelectorAll('.agent-markdown > ol > li').length, 2);
assert(doc.querySelector('ol ul li'));
assert.equal(doc.querySelectorAll('input[type=checkbox][disabled]').length, 2);
assert(doc.querySelector('blockquote p').textContent.includes('依据'));
assert.equal(doc.querySelector('.agent-markdown-table table tbody td').textContent, 'Introduction');
assert.equal(doc.querySelector('th:last-child').style.textAlign, 'right');
assert.equal(doc.querySelector('pre code').textContent, '\\section{Introduction}\nA < B & C.\n');
assert(doc.querySelector('.agent-code-header button[aria-label="复制代码"]'));
assert.equal(doc.querySelector('.agent-code-header > span').textContent, 'latex');
assert.equal(doc.querySelectorAll('.katex').length, 2);
assert(doc.querySelector('.katex-display'));
const link = doc.querySelector('a[href="https://example.com/docs"]');
assert.equal(link.target, '_blank');
assert(link.rel.includes('noopener'));
assert(!doc.querySelector('[data-footnote-ref]').hasAttribute('target'));

// Streamed prefixes, including unclosed fences/math, must stay renderable.
const prefixEnds = [1, 8, markdown.indexOf('**解释'), markdown.indexOf('```latex') + 5,
  markdown.indexOf('A < B') + 7, markdown.indexOf('```', markdown.indexOf('```latex') + 3),
  markdown.indexOf('行内公式') + 13, markdown.indexOf('E = mc') + 6, markdown.length - 6];
for (const end of prefixEnds.filter(end => end > 0)) {
  assert.doesNotThrow(() => render(markdown.slice(0, end)));
}
assert.equal(render('```js\nconst answer = 42;').querySelector('pre code').textContent, 'const answer = 42;\n');
assert.equal(render('````text\n```nested```\n````').querySelector('pre code').textContent, '```nested```\n');
const unsafe = render('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[bad](javascript:alert%281%29)\n\n$\\href{javascript:alert(1)}{x}$');
assert.equal(unsafe.querySelectorAll('script, img, [onerror], a[href^="javascript:"]').length, 0);
assert(unsafe.querySelector('.agent-markdown').textContent.includes('<script>'), 'raw HTML is displayed as text');
assert.doesNotThrow(() => render('$$\n\\invalidcommand{\n$$'));
const combined = parseHTML(renderToStaticMarkup(createElement('div', null,
  createElement(AgentMarkdown, {text:markdown}), createElement(AgentMarkdown, {text:markdown}),
))).document;
const ids = [...combined.querySelectorAll('[id]')].map(node => node.id);
assert.equal(new Set(ids).size, ids.length, 'footnote anchors must be unique across messages');
console.log(JSON.stringify({passed:true,commonMark:true,gfm:true,math:true,streamingPrefixes:true,safeHtml:true,uniqueFootnotes:true}));
