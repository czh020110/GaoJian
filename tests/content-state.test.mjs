import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext},
  }).outputText;
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => {
    const resolved = specifier.startsWith('.') ? moduleUrl(path.resolve(path.dirname(filename), specifier + (path.extname(specifier) ? '' : '.ts'))) : import.meta.resolve(specifier);
    return prefix + JSON.stringify(resolved);
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}
const { alignContent, contentSync, editContent, hasContentChanges } = await import(moduleUrl('lib/content-state.ts'));

const original = () => ({ en: 'Original $x=1$ text.', zh: '原始 $x=1$ 正文。', sync: 'aligned' });

test('typing and reverting either language removes changes and pending state', () => {
  for (const lang of ['en', 'zh']) {
    const baseline = original(), content = original();
    editContent(content, baseline, lang, content[lang] + ' addition');
    assert(hasContentChanges(content, baseline));
    assert.equal(content.sync, lang === 'zh' ? 'zh-pending' : 'en-updated');
    editContent(content, baseline, lang, baseline[lang]);
    assert(!hasContentChanges(content, baseline));
    assert.equal(content.sync, 'aligned');
  }
});

test('undoing one language preserves the other language warning', () => {
  const baseline=original(), content=original();
  editContent(content,baseline,'en','Revised English');
  editContent(content,baseline,'zh','改后的中文');
  editContent(content,baseline,'zh',baseline.zh);
  assert.equal(content.sync,'en-updated');
  editContent(content,baseline,'zh','改后的中文');
  editContent(content,baseline,'en',baseline.en);
  assert.equal(content.sync,'zh-pending');
  editContent(content,baseline,'zh',baseline.zh);
  assert.equal(content.sync,'aligned');
});

test('an explicit alignment survives edit-undo before retaining a version', () => {
  const baseline=original(), content=original();
  editContent(content,baseline,'en','Checked English');
  editContent(content,baseline,'zh','已核对中文');
  alignContent(content);
  editContent(content,baseline,'zh','临时文字');
  editContent(content,baseline,'zh','已核对中文');
  assert.equal(content.sync,'aligned');
  assert(hasContentChanges(content,baseline));
  editContent(content,baseline,'en',baseline.en);
  editContent(content,baseline,'zh',baseline.zh);
  assert.equal(content.sync,'aligned');
  assert(!hasContentChanges(content,baseline));
});

test('retaining an unaligned draft does not falsely confirm its translation', () => {
  const originalContent=original(), content=original();
  editContent(content,originalContent,'zh','尚未同步的中文');
  const retained=structuredClone(content);
  editContent(content,retained,'zh','新的临时修改');
  editContent(content,retained,'zh',retained.zh);
  assert.equal(content.sync,'zh-pending');
  assert(!hasContentChanges(content,retained));
  alignContent(content);
  editContent(content,retained,'en','Temporary English');
  editContent(content,retained,'en',retained.en);
  assert.equal(content.sync,'aligned');
});

test('legacy stale flags and no-op/coalesced edits normalize without false updates', () => {
  const baseline=original(), content={...original(),sync:'zh-pending'};
  assert.equal(contentSync(content,baseline),'aligned');
  assert.equal(editContent(content,baseline,'zh',baseline.zh),false);
  assert.equal(content.sync,'aligned');
  assert.equal(content.alignment,undefined);
  assert.equal(contentSync({...baseline,en:'Changed',sync:'zh-pending'},baseline),'en-updated');
});

test('removing a first translation restores the untranslated state', () => {
  const baseline={en:'Original',zh:'',sync:'en-updated'}, content={...baseline};
  editContent(content,baseline,'zh','首次译文');
  assert.equal(content.sync,'zh-pending');
  editContent(content,baseline,'zh','');
  assert.equal(content.sync,'en-updated');
  assert(!hasContentChanges(content,baseline));
});

test('hidden source-only edits do not count as content changes or break alignment', () => {
  const baseline=original();
  const labelled={...original(),en:'\\label{sec:sample}\n'+baseline.en,sync:'en-updated'};
  assert(!hasContentChanges(labelled,baseline));
  assert.equal(contentSync(labelled,baseline),'aligned');
  assert.equal(editContent(labelled,baseline,'en',labelled.en),false);
  assert.equal(labelled.sync,'aligned');
  const reflowed={...original(),en:baseline.en.replace(' Original','\n\n  Original\n')};
  assert(!hasContentChanges(reflowed,baseline));
  assert(hasContentChanges({...original(),en:'\\textbf{'+baseline.en+'}'},baseline),'formatting changes remain revisions');
  assert(hasContentChanges({...original(),en:baseline.en+' Additional sentence.'},baseline));
});
