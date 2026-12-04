import type { Content, Lang, TextEdit } from "./types";

export type SearchMatch = {
  blockId: string;
  lang: Lang;
  offsets: number[];
  occurrence: number;
  before: string;
  found: string;
  after: string;
  display: number | undefined;
};

export function searchReplacement(blocks: Record<string, Content>, matches: SearchMatch[], replacement: string) {
  const groups = new Map<string, SearchMatch[]>();
  for (const match of matches) {
    if (match.found === replacement) continue;
    const key = JSON.stringify([match.blockId, match.lang]);
    const group = groups.get(key);
    if (group) group.push(match);
    else groups.set(key, [match]);
  }
  const edits: TextEdit[] = [];
  const affected: SearchMatch[] = [];
  const count = { en: 0, zh: 0 };
  for (const group of groups.values()) {
    const { blockId, lang } = group[0];
    const base = blocks[blockId]?.[lang];
    if (base === undefined) continue;
    const parts: string[] = [];
    let cursor = 0;
    for (const match of group.sort((left, right) => left.offsets[0] - right.offsets[0])) {
      const start = match.offsets[0];
      if (start === undefined || start < cursor || match.offsets.at(-1)! >= base.length) continue;
      parts.push(base.slice(cursor, start), replacement);
      cursor = start;
      // Only remove mapped characters. A match may span a LaTeX command or citation.
      for (const offset of match.offsets) {
        if (offset > cursor) parts.push(base.slice(cursor, offset));
        cursor = offset + 1;
      }
      affected.push(match);
      count[lang]++;
    }
    if (cursor) edits.push({ blockId, lang, base, value: parts.join("") + base.slice(cursor) });
  }
  return { edits, affected, count };
}
