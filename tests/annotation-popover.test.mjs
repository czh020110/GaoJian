import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {parseHTML} from 'linkedom';

const asModule = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext},
}).outputText).toString('base64');
const commentsUrl = asModule(fs.readFileSync('lib/comments.ts', 'utf8'));
const identityUrl = asModule(fs.readFileSync('lib/annotation-identity.ts', 'utf8').replace('"./comments"', JSON.stringify(commentsUrl)));
const domUrl = asModule(fs.readFileSync('lib/annotation-dom.ts', 'utf8')
  .replace('"./annotation-identity"', JSON.stringify(identityUrl))
  .replace('"./comments"', JSON.stringify(commentsUrl))
  .replace('"./latex"', JSON.stringify(pathToFileURL(process.cwd() + '/lib/latex.ts').href))
  .replace('"diff"', JSON.stringify(import.meta.resolve('diff'))));
const {annotationRange} = await import(domUrl);
const {annotationPopoverPosition, followAnnotationPopover} = await import(asModule(
  fs.readFileSync('lib/annotation-popover.ts', 'utf8').replace('"./annotation-dom"', JSON.stringify(domUrl))));
const {window, document} = parseHTML('<html><body><main><div data-editor-root data-block="b1" data-lang="zh"></div></main><div id="composer"><textarea></textarea></div></body></html>');
const viewport = document.querySelector('main'), root = document.querySelector('[data-editor-root]');
const popup = document.querySelector('#composer'), input = document.querySelector('textarea');
const rect = (left, top, width, height) => ({left, top, right: left + width, bottom: top + height, width, height});
const bounds = rect(222, 122, 958, 638);
let selectedRects = [rect(600, 350, 180, 20)], height = 220, passed = 0;
document.createRange = () => ({
  setStart(node, offset) {this.startContainer = node; this.startOffset = offset;},
  setEnd(node, offset) {this.endContainer = node; this.endOffset = offset;},
  getClientRects() {return selectedRects;},
});
root.innerHTML = 'Before <strong>chosen</strong> sentence after.';
let range = annotationRange(root, {quote: 'chosen sentence'});
assert.equal(range.startContainer.textContent, 'chosen');
assert.equal(range.startOffset, 0);
assert.equal(range.endContainer.textContent, ' sentence after.');
assert.equal(range.endOffset, 9);
root.innerHTML = 'Before <del>old</del><ins>chosen</ins> sentence<button class="annotation-pin" data-ignore="true">AI</button> after.';
range = annotationRange(root, {quote: 'chosen sentence'});
assert.equal(range.startContainer.parentElement.tagName, 'INS');
assert.equal(range.endContainer.textContent, ' sentence');
assert.equal(annotationRange(root, {quote: 'old'}), null);
passed++;

const size = {width: 315, height: 220};
assert.equal(annotationPopoverPosition(selectedRects, size, bounds, true).top, 379);
const bottom = annotationPopoverPosition([rect(1100, 700, 60, 20)], size, bounds, true);
assert.equal(bottom.top, 471);
assert.equal(bottom.left, bounds.right - 12 - size.width);
assert.equal(annotationPopoverPosition([rect(600, -100, 100, 20)], size, bounds, false), null);
assert.equal(annotationPopoverPosition([rect(600, -100, 100, 20)], size, bounds, true).top, 134);
passed++;

const frames = new Map();
let nextFrame = 0;
window.requestAnimationFrame = callback => {frames.set(++nextFrame, callback); return nextFrame;};
window.cancelAnimationFrame = id => frames.delete(id);
window.innerWidth = 1200;
window.innerHeight = 800;
viewport.getBoundingClientRect = () => bounds;
Object.defineProperties(popup, {offsetWidth: {get: () => 315}, offsetHeight: {get: () => height}});
const observers = [];
globalThis.MutationObserver = window.MutationObserver;
globalThis.ResizeObserver = class {
  constructor(callback) {this.callback = callback; observers.push(this);}
  observe() {}
  unobserve() {}
  disconnect() {this.disconnected = true;}
};
const flush = () => {const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback();};
const scroll = () => document.dispatchEvent(new window.Event('scroll'));
input.value = '这里是否需要进一步解释？';
Object.defineProperty(document, 'activeElement', {value: input, configurable: true});
const anchor = {blockId: 'b1', lang: 'zh', quote: 'chosen sentence'};
const stop = followAnnotationPopover(popup, viewport, anchor, true);
assert.equal(popup.style.top, '379px');
selectedRects = [rect(600, 270, 180, 20)];
for (let i = 0; i < 8; i++) scroll();
assert.equal(frames.size, 1, 'batch all scroll events in one animation frame');
flush();
assert.equal(popup.style.top, '299px');
assert.equal(input.value, '这里是否需要进一步解释？');
assert.equal(document.activeElement, input);
passed++;

// Editor blur rebuilds the DOM after focus enters the composer. Re-anchor using
// the saved quote, without reading the current browser selection or focusing it.
const priorNode = range.startContainer;
root.innerHTML = 'Before <em>chosen sentence</em> after.';
await Promise.resolve();
flush();
assert(!priorNode.isConnected);
assert.equal(popup.style.visibility, 'visible');
selectedRects = [rect(600, 210, 180, 20)];
scroll(); flush();
assert.equal(popup.style.top, '239px');
assert.equal(document.activeElement, input);
assert.equal(input.value, '这里是否需要进一步解释？');
passed++;

selectedRects = [rect(600, -100, 180, 20)];
scroll(); flush();
assert.equal(popup.style.top, '134px');
assert.equal(popup.style.visibility, 'visible');
selectedRects = [rect(600, 700, 180, 20)];
scroll(); flush();
assert.equal(popup.style.top, '471px');
height = 300;
observers[0].callback(); flush();
assert.equal(popup.style.top, '391px');
assert.equal(input.value, '这里是否需要进一步解释？');
passed++;

// A responsive layout may replace the editor root itself.
const replacement = document.createElement('div');
replacement.dataset.editorRoot = '';
replacement.dataset.block = 'b1'; replacement.dataset.lang = 'zh';
replacement.textContent = 'Before chosen sentence after.';
root.replaceWith(replacement);
await Promise.resolve(); flush();
assert.equal(popup.style.visibility, 'visible');
selectedRects = [rect(550, 320, 150, 20)];
scroll(); flush();
assert.equal(popup.style.left, '550px');
assert.equal(popup.style.top, '349px');
window.innerHeight = 500;
window.innerWidth = 700;
window.dispatchEvent(new window.Event('resize')); flush();
assert.equal(popup.style.maxWidth, '454px');
assert(parseFloat(popup.style.left) + 315 <= 688);
assert(parseFloat(popup.style.top) + height <= 488);
assert.equal(input.value, '这里是否需要进一步解释？');
window.innerHeight = 800;
window.innerWidth = 1200;
window.dispatchEvent(new window.Event('resize')); flush();
passed++;
stop();
assert(observers[0].disconnected);
scroll(); assert.equal(frames.size, 0);
passed++;

selectedRects = [rect(600, -100, 180, 20)];
const stopBubble = followAnnotationPopover(popup, viewport, anchor, false);
assert.equal(popup.style.visibility, 'hidden');
selectedRects = [rect(600, 280, 180, 20)];
scroll(); flush();
assert.equal(popup.style.visibility, 'visible');
stopBubble();
await Promise.resolve();
assert.equal(frames.size, 0);
passed++;

console.log(JSON.stringify({passed,scrollFollowsSelection:true,draftAndFocusPreserved:true,domReplacement:true,cleanup:true}));
