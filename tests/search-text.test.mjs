import assert from 'node:assert/strict';
import { searchableText, searchRegex, plainText } from '../lib/latex.ts';
import { searchReplacement } from '../lib/search.ts';

const checks = [];
const raw1 = 'The \\textbf{training} phase uses \\cite{kim2023} and \\label{sec:train}\n  only during  training.';
// plainText parity: the searchable text must equal plainText output.
const s1 = searchableText(raw1);
assert.equal(s1.text, plainText(raw1));
checks.push('searchable text matches plainText output exactly');

// Command names, cite/ref/label keys and comments never become searchable text.
assert(!s1.text.includes('textbf') && !s1.text.includes('kim2023') && !s1.text.includes('sec:train'), s1.text);
const raw2 = 'Align % hidden comment\n with the \\ref{fig:a} target.';
assert.equal(searchableText(raw2).text, plainText(raw2));
assert(!searchableText(raw2).text.includes('hidden') && !searchableText(raw2).text.includes('fig:a'));
checks.push('comments, cite keys and ref targets stay out of matches');

// A raw-span replacement through the offset map keeps every other mapping valid.
const query = 'training', replacement = 'inference';
const re = searchRegex(query, {});
const s = searchableText(raw1);
const spans = [];
for (let m; (m = re.exec(s.text));) spans.push([s.map[m.index], s.map[m.index + m[0].length - 1] + 1]);
let value = raw1;
for (const [start, end] of [...spans].sort((a, b) => b[0] - a[0])) value = value.slice(0, start) + replacement + value.slice(end);
assert.equal(plainText(value), plainText(raw1).replace(new RegExp(query, 'gi'), replacement));
assert(value.includes('\\cite{kim2023}') && value.includes('\\label{sec:train}'));
checks.push('replacement maps readable matches back to raw LaTeX and preserves commands');

// Collapsed whitespace matches map onto the first raw whitespace char.
const raw3 = 'alpha\n  beta';
const s3 = searchableText(raw3);
const m3 = searchRegex('alpha beta', {}).exec(s3.text);
assert(m3);
const start = s3.map[m3.index], end = s3.map[m3.index + m3[0].length - 1] + 1;
assert.equal(raw3.slice(start, end), 'alpha\n  beta');
checks.push('matches across collapsed whitespace map to the raw span');

// Whole-word boundaries only apply to latin words; case toggle works.
assert.deepEqual([...searchableText(raw1).text.matchAll(searchRegex('TRAINING', { caseSensitive: true }))], []);
assert.equal([...searchableText(raw1).text.matchAll(searchRegex('TRAINING', {}))].length, 2);
assert.deepEqual([...searchableText('isomerized training').text.matchAll(searchRegex('train', { wholeWord: true }))], []);
assert.equal([...searchableText('isomerized training').text.matchAll(searchRegex('train', {}))].length, 1);
checks.push('case toggle and whole-word boundaries behave like a normal editor search');

// Replacement across an inline command or citation keeps the hidden source.
const formatted = 'alpha \\textbf{beta}, then alpha \\cite{key}beta.';
const formattedText = searchableText(formatted);
const formattedMatches = [...formattedText.text.matchAll(searchRegex('alpha beta'))].map((match, occurrence) => ({
  blockId: 'block', lang: 'en', occurrence, found: match[0],
  offsets: formattedText.map.slice(match.index, match.index + match[0].length),
}));
const batch = searchReplacement({ block: { en: formatted, zh: '' } }, formattedMatches, 'new');
assert.deepEqual(batch.count, { en: 2, zh: 0 });
assert.equal(batch.edits[0].value, 'new\\textbf{}, then new\\cite{key}.');
assert.equal(batch.edits[0].base, formatted);
checks.push('actual replacement plan preserves LaTeX across matched formatting and citation boundaries');

console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
