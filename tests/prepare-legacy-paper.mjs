import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { manuscriptFixture } from './manuscript-fixture.mjs';

const data = process.argv[2];
if (!data) throw new Error('Supply an existing disposable data directory');
const root = join(data, 'legacy-paper');
const paperDir = join(root, 'paper');
const files = ['example.tex', 'references.bib', 'figures/example.png'];
const paper = manuscriptFixture();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfoAAAAASUVORK5CYII=', 'base64');

mkdirSync(root, { mode: 0o700 });
mkdirSync(join(paperDir, 'figures'), { recursive: true });
mkdirSync(join(root, 'figures'));
writeFileSync(join(root, 'seed.json'), JSON.stringify(paper), { mode: 0o600 });
writeFileSync(join(paperDir, 'manifest.json'), JSON.stringify(files));
writeFileSync(join(paperDir, 'example.tex'), paper.original);
writeFileSync(join(paperDir, 'references.bib'), paper.bib);
writeFileSync(join(paperDir, 'figures/example.png'), png);
writeFileSync(join(root, 'figures/example.png'), png);
