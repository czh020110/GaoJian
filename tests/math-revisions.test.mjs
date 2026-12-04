import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {renderBlock, serialize} from '../lib/latex.ts';
import {manuscriptFixture} from './manuscript-fixture.mjs';

const {window, document} = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;
const context = {cites:{}, refs:{}};
const equation = body => `\\begin{equation}\n${body}\n\\end{equation}`;

function render(value, baseline) {
  const root = document.createElement('div');
  root.innerHTML = renderBlock(value, 'math', context, 7, baseline);
  assert.equal(serialize(root), value, 'Revision decorations must not enter LaTeX');
  assert.equal(root.querySelectorAll('.katex-error,.math-error').length, 0);
  assert.equal(root.querySelector('.math-source-diff,code'), null);
  return root;
}

test('changed fractions and scripts display rendered old and new formulas directly', () => {
  const previous = equation(String.raw`f(x)=\frac{x^2+1}{n}+\sum_{i=1}^{N}a_i`);
  const current = equation(String.raw`f(x)=\frac{x^3-1}{n+1}+\sum_{i=1}^{M}b_i`);
  const root = render(current, previous);
  assert.equal(root.querySelectorAll('del.math-revision .katex').length, 1);
  assert.equal(root.querySelectorAll('ins.math-revision .katex').length, 1);
  assert.equal(root.querySelector('del.math-revision').dataset.ignore, 'true');
  assert.equal(root.querySelector('del.math-revision [data-atom]'), null);
  assert.equal(root.querySelector('ins.math-revision [data-atom]').dataset.raw, current);
});

test('new or removed equations display only their corresponding revision', () => {
  const value = equation(String.raw`E=mc^2`);
  const inserted = render(value, '');
  assert.equal(inserted.querySelectorAll('ins.math-revision').length, 1);
  assert.equal(inserted.querySelectorAll('del.math-revision').length, 0);
  const removed = render('', value);
  assert.equal(removed.querySelectorAll('del.math-revision').length, 1);
  assert.equal(removed.querySelectorAll('ins.math-revision').length, 0);
});

test('label-only changes render both complete versions even when the expressions are identical', () => {
  const previous = equation(String.raw`x=\sqrt{a^2+b^2}`);
  const current = equation(String.raw`x=\sqrt{a^2+b^2}\label {eq:radius}`);
  const inserted = render(current, previous);
  assert.equal(inserted.querySelectorAll('del.math-revision .katex').length, 1);
  assert.equal(inserted.querySelectorAll('ins.math-revision .katex').length, 1);
  assert.equal(inserted.querySelector('ins.math-revision [data-atom]').dataset.raw, current);
  const removed = render(previous, current);
  assert.equal(removed.querySelectorAll('.math-revision .katex').length, 2);
});

test('renamed labels and whitespace edits use the same complete formula comparison', () => {
  const renamed = render(equation(String.raw`x=1\label{eq:new}`),equation(String.raw`x=1\label{eq:old}`));
  assert.equal(renamed.querySelectorAll('.math-revision .katex').length, 2);
  const whitespace = render(equation('x  = 1'),equation('x = 1'));
  assert.equal(whitespace.querySelectorAll('.math-revision .katex').length, 2);
});

test('comment edits render complete formulas without source chips or injected HTML', () => {
  const root = render(equation('x=1 % <script>new</script>'),equation('x=1 % previous'));
  assert.equal(root.querySelectorAll('.math-revision .katex').length, 2);
  assert.equal(root.querySelector('script'), null);
});

test('unchanged formulas and review-off rendering remain neutral and editable', () => {
  const source = equation(String.raw`\mathbf{F}=\begin{bmatrix}a&b\\c&d\end{bmatrix}`);
  for (const baseline of [undefined, source]) {
    const root = render(source, baseline);
    assert.equal(root.querySelectorAll('ins,del,.math-source-diff').length,0);
    assert.equal(root.querySelector('[data-atom]').dataset.raw,source);
  }
  assert.equal(renderBlock('','math',context,7),'');
});

test('multiline display environments retain valid mathematical layout in both revisions', () => {
  const samples = [
    String.raw`\begin{align}a&=b\\c&=d\end{align}`,
    String.raw`\begin{alignat*}{2}a&=b&\quad c&=d\end{alignat*}`,
    String.raw`\begin{gather}a=b\\c=d\end{gather}`,
    String.raw`\begin{multline}a+b\\+c=d\end{multline}`,
  ];
  for (const previous of samples) {
    const current = previous.replace(/=([a-z])/, '=$1+1');
    const root = render(current,previous);
    assert.equal(root.querySelectorAll('.math-revision').length,2);
  }
});

test('manuscript equations compare complete versions for label-only edits', () => {
  const paper = manuscriptFixture();
  const blocks = paper.blocks.filter(block => block.type === 'math');
  assert(blocks.length > 0);
  for (const block of blocks) {
    const current = block.en.replace(/\\end\{equation\*?\}/, ending => String.raw`\label{qa:` + block.id + '}\n' + ending);
    assert.notEqual(current, block.en);
    const root = render(current,block.en);
    assert.equal(root.querySelectorAll('del.math-revision .katex').length,1,block.id);
    assert.equal(root.querySelectorAll('ins.math-revision .katex').length,1,block.id);
  }
});
