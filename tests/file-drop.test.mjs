import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parseHTML } from 'linkedom';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText;
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => {
    let resolved;
    if (specifier.startsWith('.')) {
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base, base + '.ts', base + '.tsx'].find(name => fs.existsSync(name));
      assert(target, specifier);
      resolved = moduleUrl(target);
    } else resolved = import.meta.resolve(specifier);
    return prefix + JSON.stringify(resolved);
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}
const { isFileDrag, fileDropTarget, readDroppedFiles, planFileUploads, checkFileUploads } = await import(moduleUrl('lib/file-drop.ts'));
const { projectPath, projectPathConflict, maxProjectFileSize, maxProjectSize } = await import(moduleUrl('lib/project-file-path.ts'));
const file=(name,text='payload')=>new File([text],name,{type:'text/plain'});
const item=(name,relativePath=name)=>({file:file(name),relativePath});
const info=(path,size=7,deleted=false)=>({path,size,deleted,main:false,mime:'text/plain',preview:'text'});
let passed=0;
const {document}=parseHTML('<html><body><section id="root" data-drop-folder=""><div data-drop-folder="figures"><button><span id="folder">Figures</span></button><div data-drop-folder="figures/detail"><button><span id="nested-folder">Detail</span></button><div><span id="nested-file">Nested chart</span></div></div><div><span id="file">Chart</span></div></div><div><span id="root-file">Root file</span></div><span id="blank"></span></section><div data-drop-folder="outside" id="outside"></div></body></html>');
const root=document.querySelector('#root');
assert.deepEqual(fileDropTarget(document.querySelector('#folder'),root),{path:'figures'});
assert.deepEqual(fileDropTarget(document.querySelector('#nested-folder'),root),{path:'figures/detail'});
assert.deepEqual(fileDropTarget(document.querySelector('#nested-file'),root),{path:'figures/detail'});
assert.deepEqual(fileDropTarget(document.querySelector('#file'),root),{path:'figures'});
assert.deepEqual(fileDropTarget(document.querySelector('#root-file'),root),{path:''});
assert.deepEqual(fileDropTarget(document.querySelector('#blank'),root),{path:''});
assert.deepEqual(fileDropTarget(document.querySelector('#outside'),root),{path:''});
assert.deepEqual(fileDropTarget(null,root),{path:''});
assert(isFileDrag({types:['Files']}));assert(!isFileDrag({types:['text/plain']}));passed++;

assert.deepEqual(planFileUploads([item('chart.png')],{path:'figures/detail'}).map(x=>x.path),['figures/detail/chart.png']);
const onFile=fileDropTarget(document.querySelector('#file'),root);
assert.deepEqual(planFileUploads([item('new-name.png')],onFile).map(x=>x.path),['figures/new-name.png']);
assert.deepEqual(planFileUploads([item('a.txt'),item('b.txt')],onFile).map(x=>x.path),['figures/a.txt','figures/b.txt']);
assert.deepEqual(planFileUploads([item('a.txt'),item('b.txt')],{path:''}).map(x=>x.path),['a.txt','b.txt']);
assert.deepEqual(planFileUploads([item('a.txt','bundle/sub/a.txt')],{path:'assets'}).map(x=>x.path),['assets/bundle/sub/a.txt']);
assert.throws(()=>planFileUploads([item('same'),item('same')],{path:''}),/路径重复/);passed++;

const fileEntry=(name,text='data')=>({name,isFile:true,isDirectory:false,file(resolve){setTimeout(()=>resolve(file(name,text)),0);}});
function directory(name,batches){return {name,isFile:false,isDirectory:true,createReader(){let index=0;return {readEntries(resolve){setTimeout(()=>resolve(batches[index++]||[]),0);}};}};}
const nested=directory('bundle',[[directory('sub',[[fileEntry('a.txt')]])],Array.from({length:100},(_,i)=>fileEntry('f'+i+'.txt')),[fileEntry('last.txt')]]);
let captures=0;
const transfer={types:['Files'],items:[{kind:'file',webkitGetAsEntry(){captures++;return nested;},getAsFile(){captures++;return null;}},{kind:'file',getAsFile(){captures++;return file('top.txt');}}],files:[]};
const pending=readDroppedFiles(transfer);
transfer.items=[];transfer.files=[];
const entries=await pending;
assert.equal(captures,3,'all handles must be captured synchronously during drop');
assert.equal(entries.length,103,'directory readers must consume every page, not only the first 100 entries');
assert.equal(entries[0].relativePath,'bundle/sub/a.txt');
assert(entries.some(x=>x.relativePath==='bundle/last.txt'));assert.equal(entries.at(-1).relativePath,'top.txt');
assert.equal(planFileUploads(entries,{path:'resources'}).at(-1).path,'resources/top.txt');passed++;

const plain=file('plain.txt');
assert.equal((await readDroppedFiles({items:[],files:[plain]}))[0].relativePath,'plain.txt');
const folderFile=file('a.txt');Object.defineProperty(folderFile,'webkitRelativePath',{value:'folder/sub/a.txt'});
assert.equal((await readDroppedFiles({items:[],files:[folderFile]}))[0].relativePath,'folder/sub/a.txt');
await assert.rejects(readDroppedFiles({items:[{kind:'file',webkitGetAsEntry:()=>directory('empty',[]),getAsFile:()=>null}],files:[]}),/空文件夹/);
const tooLarge=file('large.bin');Object.defineProperty(tooLarge,'size',{value:maxProjectFileSize+1});
await assert.rejects(readDroppedFiles({items:[],files:[tooLarge]}),/40 MB/);
await assert.rejects(readDroppedFiles({items:[{kind:'file',webkitGetAsEntry:()=>directory('..',[]),getAsFile:()=>null}],files:[]}),/相对路径/);passed++;

const uploads=planFileUploads([item('a.txt'),item('b.txt')],{path:'assets'});
assert.deepEqual(checkFileUploads(uploads,[info('assets/a.txt'),info('assets/b.txt',7,true)]),['assets/a.txt']);
assert.deepEqual(checkFileUploads(planFileUploads([item('new-name.png')],onFile),[info('figures/chart.png'),info('other/new-name.png')]),[],'a different name or a match in another folder never counts as a replacement');
assert.deepEqual(checkFileUploads(planFileUploads([item('chart.png')],onFile),[info('figures/chart.png'),info('other/chart.png')]),['figures/chart.png']);
assert.throws(()=>checkFileUploads(planFileUploads([item('new','assets/a.txt/child')],{path:''}),[info('assets/a.txt'),info('assets/a.txt.png')]),/目录冲突/);
assert(projectPathConflict(['a','a.png','a/b']));assert(!projectPathConflict(['a.png','a/b']));
assert.throws(()=>checkFileUploads(uploads,Array.from({length:600},(_,i)=>info('old/'+i))),/600/);
const sized=(name,size)=>{const value=file(name);Object.defineProperty(value,'size',{value:size});return {file:value,relativePath:name};};
const full=planFileUploads(Array.from({length:4},(_,i)=>sized('part'+i,maxProjectFileSize)),{path:''});
assert.deepEqual(checkFileUploads(full,[]),[]);
assert.throws(()=>checkFileUploads(full,[info('extra',1)]),/160 MB/);
assert.equal(full.reduce((sum,item)=>sum+item.file.size,0),maxProjectSize);
assert.deepEqual(checkFileUploads(planFileUploads([sized('existing',1)],{path:''}),[info('existing',maxProjectFileSize)]),['existing']);passed++;

for(const path of ['../escape','/absolute','a//b','a\\b','a/constructor/x','.git/config','a/.gaojian-secret','a/./b'])assert.throws(()=>projectPath(path));
assert.equal(projectPath('figures/中文 图 1.png'),'figures/中文 图 1.png');
assert.throws(()=>planFileUploads([item('a')],{path:'../elsewhere'}));passed++;
console.log(JSON.stringify({passed,dropTargets:true,folderPaging:true,synchronousCapture:true,overwritePlan:true,sharedPathValidation:true,limitsAndConflicts:true}));
