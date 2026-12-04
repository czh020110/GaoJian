import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { renderRevision, revisionChangeCount, serialize } from '../lib/latex.ts';
import { parseManuscript } from '../lib/manuscript.ts';

const { document, window } = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;
const context = { cites: { bench: 9 }, refs: {} };

function table(notes = '') {
  return String.raw`\begin{table*}
\begin{threeparttable}
\caption{Results}
\begin{tabular}{lc}
Name & Score \\
MDNet & 10 \\
\end{tabular}
${notes}
\end{threeparttable}
\end{table*}`;
}

function render(source, baseline = source) {
  const root = document.createElement('div');
  root.innerHTML = renderRevision(source, baseline, 'table', context, 1);
  return root;
}

test('imported table notes render below the table with their inline LaTeX and edit offsets', () => {
  for (const body of [
    String.raw`\textsuperscript{*}\,MDNet uses $F_1$ from Wu et al.~\cite{bench}.`,
    String.raw`\textsuperscript{*}\,MDNet 的 $F_1$ 引自 Wu 等~\cite{bench}。`,
  ]) {
    const source = table(String.raw`\begin{tablenotes}
\item[] ${body}
\end{tablenotes}`);
    const paper = parseManuscript(`\\begin{document}\n\\section{Results}\n${source}\n\\end{document}`);
    const block = paper.blocks.find(block => block.type === 'table');
    assert.equal(block.en, source);
    const root = render(block.en);
    const notes = root.querySelector('.table-scroll').nextElementSibling;
    assert(notes.matches('.table-notes'));
    assert.equal(notes.querySelector('sup').textContent, '*');
    assert.equal(notes.querySelector('.citation').textContent, '[9]');
    assert(notes.querySelector('.katex'));
    assert(notes.textContent.includes('\u2009MDNet'));
    const editable = notes.querySelector('[data-edit-start]');
    assert.equal(source.slice(+editable.dataset.editStart, +editable.dataset.editEnd), body);
    assert.equal(serialize(editable), body);
  }
});

test('table note labels and multiple items display without environment options or commented items', () => {
  const root = render(table(String.raw`% \begin{tablenotes}\item[!] Hidden\end{tablenotes}
\begin{tablenotes}[flushleft]
  \footnotesize
  \item [a] First note. % \item[c] hidden item
    Continues on the next source line.
  \item Second note with 10\%.
\end{tablenotes}`));
  const notes = root.querySelectorAll('.table-notes li');
  assert.equal(notes.length, 2);
  assert.equal(notes[0].querySelector('sup').textContent, 'a');
  assert.match(notes[0].textContent, /First note\.\s+Continues/);
  assert.equal(notes[1].textContent, 'Second note with 10%.');
  assert.doesNotMatch(root.textContent, /flushleft|hidden|Hidden|footnotesize/);
  assert.equal(render(table()).querySelector('.table-notes'), null);
});

test('note revisions use draft offsets and count alongside cell revisions', () => {
  const before = table(String.raw`\begin{tablenotes}
\item[a] Old note.
\item[b] Shared note.
\end{tablenotes}`);
  const edited = before.replace('Old note', 'New note').replace('MDNet & 10', 'MDNet & 11');
  assert.equal(revisionChangeCount(before, edited, 'table'), 2);
  const root = render(edited, before);
  assert.equal(root.querySelector('.table-notes del').textContent, 'Old');
  assert.equal(root.querySelector('.table-notes ins').textContent, 'New');

  const added = before.replace(String.raw`\item[a]`, `\\item Inserted note.\n\\item[a]`);
  const inserted = render(added, before);
  assert.equal(inserted.querySelector('.table-notes ins').textContent, 'Inserted note.');
  assert.equal(inserted.querySelector('.table-notes del'), null);
  const shifted = inserted.querySelectorAll('.table-notes li')[2].querySelector('span[data-edit-start]');
  assert.equal(added.slice(+shifted.dataset.editStart, +shifted.dataset.editEnd), 'Shared note.');
  const removed = render(before, added);
  assert.equal(removed.querySelector('.table-notes del').textContent, 'Inserted note.');
  assert.equal(removed.querySelector('.table-notes del').closest('[data-edit-start]'), null);
  assert.equal(revisionChangeCount(before, added, 'table'), 1);
  assert.equal(revisionChangeCount(added, before, 'table'), 1);
});
