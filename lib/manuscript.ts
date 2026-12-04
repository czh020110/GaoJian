import type { Block, Content, DocState } from "./types";

export const SOURCE_INDEX_VERSION = 2;

export type Chapter = {
  id: string;
  title: string;
  start: number;
  end: number;
};
export type Manuscript = {
  filename: string;
  original: string;
  bib: string;
  blocks: Block[];
  cites: Record<string, number>;
  refs: Record<string, any>;
  bibliography: Record<string, any>;
  metadata?: { title: string; authors: string; shortTitle: string };
  chapters?: Chapter[];
  assetId?: string;
  importedAt?: string;
  importedBy?: string;
  importedByUserId?: string;
  bibEdited?: boolean;
  textCoverageVersion?: number;
  sourceIndexVersion?: number;
};

// Mask comments without moving source offsets, including commented-out titles.
export function maskComments(source: string) {
  return source.replace(/(?<!\\)%[^\n]*/g, (value) => " ".repeat(value.length));
}

function group(source: string, open: number) {
  if (source[open] !== "{") return null;
  let depth = 1;
  for (let i = open + 1; i < source.length; i++) {
    if (source[i] === "\\") {
      i++;
      continue;
    }
    if (source[i] === "{") depth++;
    else if (source[i] === "}") depth--;
    if (!depth) return { start: open + 1, end: i, next: i + 1 };
  }
  return null;
}

// Only commands known to produce no visible text qualify. Unknown macros,
// equations and prose must remain readable/editable even when not understood.
export function isSourceMetadata(source: string): boolean {
  const text = maskComments(source);
  const argumentsFor: Record<string, number> = { label: 1, vspace: 1, hspace: 1, setlength: 2 };
  const declarations = new Set(["centering", "small", "footnotesize", "scriptsize", "noindent", "normalsize", "vfill", "relax", "protect"]);
  let at = 0, found = false;
  while (at < text.length) {
    if (/\s/.test(text[at])) { at++; continue; }
    if (text[at] === "{") {
      const scope = group(text, at);
      if (!scope || !isSourceMetadata(text.slice(scope.start, scope.end))) return false;
      found = true; at = scope.next; continue;
    }
    const command = /^\\([A-Za-z]+)(\*)?/.exec(text.slice(at));
    if (!command) return false;
    const name = command[1];
    if (command[2] && name !== "vspace" && name !== "hspace") return false;
    const count = Object.hasOwn(argumentsFor, name) ? argumentsFor[name] : undefined;
    if (count === undefined && !declarations.has(name)) return false;
    at += command[0].length;
    for (let argument = 0; argument < (count || 0); argument++) {
      while (/\s/.test(text[at] || "x")) at++;
      const value = group(text, at);
      if (!value) return false;
      at = value.next;
    }
    found = true;
  }
  return found;
}

export function isReadingBlock(block: Block, content: Pick<Content, "en" | "zh"> = block, baseline?: Pick<Content, "en" | "zh">) {
  if (block.type !== "metadata" && !(block.type === "paragraph" && isSourceMetadata(block.en))) return true;
  // Preserve any actual text an author previously entered into an old metadata
  // row, and preserve its deletion in a comparison. No content is discarded.
  return [content.en, content.zh, baseline?.en, baseline?.zh]
    .some(value => Boolean(value?.trim()) && !isSourceMetadata(value!));
}

function command(source: string, name: string) {
  const match = new RegExp("\\\\" + name + "(?:\\[[^\\]]*\\])?\\s*\\{").exec(
    maskComments(source),
  );
  return match ? group(source, match.index + match[0].length - 1) : null;
}

export function sourceText(source: string) {
  let text = maskComments(source);
  for (const name of [
    "thanks",
    "IEEEmembership",
    "affiliation",
    "email",
    "footnote",
  ]) {
    let match;
    const pattern = new RegExp("\\\\" + name + "\\s*\\{");
    while ((match = pattern.exec(text))) {
      const value = group(text, match.index + match[0].length - 1);
      if (!value) break;
      text = text.slice(0, match.index) + text.slice(value.next);
    }
  }
  return text
    .replace(/\\and\b/g, ", ")
    .replace(/\\\\/g, ", ")
    .replace(/\\[A-Za-z]+\*?(?:\[[^\]]*\])?/g, "")
    .replace(/[{}]/g, "")
    .replace(/~/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .trim();
}

export function metadata(source: string) {
  const titleArg = command(source, "title");
  const authorArg = command(source, "author");
  const title = titleArg
    ? sourceText(source.slice(titleArg.start, titleArg.end))
    : "";
  const authors = authorArg
    ? sourceText(source.slice(authorArg.start, authorArg.end))
    : "";
  const prefix = title.match(/^([^:：]{2,32})[:：]/)?.[1];
  return {
    title,
    authors,
    shortTitle: prefix || title.slice(0, 32) || "论文工作区",
  };
}

// LaTeX supplies these names when no explicit heading appears in the document.
// Respect author-defined names; section titles never pass through a translation map.
export function documentLabels(source: string) {
  const masked = maskComments(source);
  function label(names: string[], fallback: string) {
    for (const name of names) {
      const pattern = new RegExp(
        "\\\\(?:renewcommand|providecommand|newcommand)\\*?\\s*(?:\\{\\\\" +
          name + "\\}|\\\\" + name + "\\b)\\s*\\{", "g",
      );
      const matches = [...masked.matchAll(pattern)];
      const match = matches.at(-1);
      const value = match && group(source, match.index! + match[0].length - 1);
      if (value) return sourceText(source.slice(value.start, value.end));
    }
    return fallback;
  }
  return {
    abstract: label(["abstractname"], "Abstract"),
    references: label(["refname", "bibname"], "References"),
  };
}

export function currentChapters(paper: Manuscript, state?: Pick<DocState, "blocks">) {
  return (paper.chapters || []).map((chapter) => {
    const heading = paper.blocks.find(
      (block) => block.type === "section" && block.chapter === chapter.id,
    );
    return {
      ...chapter,
      title: heading
        ? sourceText(state?.blocks[heading.id]?.en ?? heading.en)
        : chapter.title,
    };
  });
}

export function currentReferences(paper: Manuscript, state?: Pick<DocState, "blocks">) {
  // Block edits can change labels without replacing the imported manuscript.
  const refs: Manuscript["refs"] = {};
  const byId = new Map(paper.blocks.map(block => [block.id, block]));
  for (const block of paper.blocks) {
    const source = maskComments(state?.blocks[block.id]?.en ?? block.en);
    for (const match of source.matchAll(/(?<!\\)\\label\s*\{([^}]+)\}/g)) {
      const key = match[1].trim();
      const original = paper.refs[key];
      const owner = block.referenceOwner && byId.get(block.referenceOwner) || block;
      refs[key] = {
        block: owner.id,
        number: owner.number ?? (original?.block === owner.id ? original.number : ""),
        type: owner.type,
      };
    }
  }
  return refs;
}

export function manuscriptSource(paper: Manuscript, state?: Pick<DocState, "blocks">) {
  if (!state) return paper.original;
  let text = "", position = 0;
  for (const block of paper.blocks) {
    text += paper.original.slice(position, block.start) + (state.blocks[block.id]?.en ?? block.en);
    position = block.end;
  }
  return text + paper.original.slice(position);
}

function citationNumbers(sources: string[], canNumber: (key: string) => boolean = () => true) {
  const numbers = new Map<string, number>();
  for (const source of sources) {
    for (const match of maskComments(source).matchAll(/(?<!\\)(?:\\\\)*\\cite\w*(?:\[[^\]]*\])*\{([^}]+)\}/g)) {
      for (const value of match[1].split(",")) {
        const key = value.trim();
        if (key && !numbers.has(key) && canNumber(key)) numbers.set(key, numbers.size + 1);
      }
    }
  }
  return Object.fromEntries(numbers);
}

function numberedReferences(paper: Manuscript, english: string, translations: string[], bibliography: Manuscript["bibliography"]) {
  const inlineEntries = new Set(Array.from(maskComments(english).matchAll(/\\bibitem(?:\[[^\]]*\])?\s*\{([^}]+)\}/g), match => match[1].trim()));
  // Retain the import's numbering behavior for projects with only a .tex file.
  return citationNumbers([english, ...translations], key =>
    Object.hasOwn(bibliography, key) || inlineEntries.has(key) || Object.hasOwn(paper.cites, key),
  );
}

export function currentCitations(paper: Manuscript, state?: Pick<DocState, "blocks">) {
  const english = manuscriptSource(paper, state);
  // The English master sets the numbering order. Translation-only citations follow it.
  const translations = paper.blocks.map(block => state?.blocks[block.id]?.zh ?? block.zh ?? "");
  return numberedReferences(paper, english, translations, paper.bibliography);
}

export function baselineCitations(paper: Manuscript, state: Pick<DocState, "baseline" | "sourceBaseline" | "removedBlocks">) {
  const english = state.sourceBaseline?.tex ?? manuscriptSource(paper, { blocks: state.baseline });
  const bibliography = state.sourceBaseline && state.sourceBaseline.bib !== paper.bib
    ? parseBibliography(state.sourceBaseline.bib)
    : paper.bibliography;
  const translations = [
    ...Object.values(state.baseline).map(block => block.zh),
    ...Object.values(state.removedBlocks || {}).map(item => item.baseline.zh),
  ];
  return { cites: numberedReferences(paper, english, translations, bibliography), bibliography };
}

export function enrichManuscript(input: Manuscript): Manuscript {
  const paper = structuredClone(input);
  const masked = maskComments(paper.original);
  // Older imports omitted the abstract. Add only missing ranges and keep all old IDs.
  const abstract = /\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/.exec(
    masked,
  );
  if (abstract) {
    const rawStart = abstract.index + "\\begin{abstract}".length;
    const raw = paper.original.slice(rawStart, rawStart + abstract[1].length);
    const start = rawStart + raw.length - raw.trimStart().length;
    const end = rawStart + raw.trimEnd().length;
    if (
      end > start &&
      !paper.blocks.some((block) => block.start <= start && block.end >= end)
    ) {
      paper.blocks.push({
        id: "abstract-" + start,
        start,
        end,
        type: "paragraph",
        chapter: "abstract",
        en: paper.original.slice(start, end),
        zh: "",
      });
    }
  }
  const authors = command(paper.original, "author");
  if (
    authors &&
    !paper.blocks.some(
      (block) => block.start <= authors.start && block.end >= authors.end,
    )
  ) {
    paper.blocks.push({
      id: "author-" + authors.start,
      start: authors.start,
      end: authors.end,
      type: "author",
      chapter: "abstract",
      en: paper.original.slice(authors.start, authors.end),
      zh: "",
    });
  }
  paper.blocks.sort((left, right) => left.start - right.start);
  const needsCoverage = paper.textCoverageVersion !== 1;
  if ((needsCoverage || paper.sourceIndexVersion !== SOURCE_INDEX_VERSION) && masked.includes("\\begin{document}")) {
    // Older indexes omitted prose adjacent to display equations. Recover only
    // uncovered source ranges and keep every existing identity and translation.
    const existing = [...paper.blocks];
    for (const block of parseBlocks(paper.original)) {
      if ((!needsCoverage || block.type !== "paragraph") && block.type !== "metadata") continue;
      if (existing.some(item => item.start < block.end && item.end > block.start)) continue;
      const prose = maskComments(block.en).replace(/\\label\s*\{[^}]*\}/g, "").trim();
      if (block.type !== "metadata" && !prose) continue;
      const previous = existing.findLast(item => item.start <= block.start);
      paper.blocks.push({ ...block, id: (block.type === "metadata" ? "metadata-" : "prose-") + block.start, chapter: previous?.chapter || block.chapter });
    }
    paper.blocks.sort((left, right) => left.start - right.start);
  }
  paper.textCoverageVersion = 1;
  let reference: Block | undefined, previous: Block | undefined;
  for (const block of paper.blocks) {
    if (block.type === "paragraph" && isSourceMetadata(block.en)) block.type = "metadata";
    if (block.type === "metadata") {
      block.referenceOwner = (reference || previous)?.id;
      continue;
    }
    if (["section", "subsection", "math", "figure", "table"].includes(block.type)) reference = block;
    previous = block;
  }
  paper.sourceIndexVersion = SOURCE_INDEX_VERSION;
  const references = currentReferences(paper);
  for (const block of paper.blocks.filter(block => block.type === "metadata")) {
    for (const match of maskComments(block.en).matchAll(/(?<!\\)\\label\s*\{([^}]+)\}/g)) {
      const key = match[1].trim();
      if (references[key]) paper.refs[key] = references[key];
    }
  }
  paper.metadata = metadata(paper.original);
  if (!paper.original.trim()) {
    paper.chapters = [];
    return paper;
  }
  const sections = [
    ...masked.matchAll(/\\section\*?(?:\[[^\]]*\])?\s*\{/g),
  ].map((match) => {
    const value = group(paper.original, match.index! + match[0].length - 1)!;
    const block = paper.blocks.find(
      (item) => item.start >= match.index! && item.start <= value.next,
    );
    return {
      id: block?.chapter || "section-" + match.index,
      title: sourceText(paper.original.slice(value.start, value.end)),
      start: match.index!,
      end: paper.original.length,
    };
  });
  const bodyStart = masked.indexOf("\\begin{document}");
  const abstractStart = abstract?.index ?? Math.max(0, bodyStart);
  const frontMatter = paper.blocks.some(
    (block) => block.chapter === "abstract" && !["title", "author"].includes(block.type),
  );
  paper.chapters = [
    ...(abstract || frontMatter ? [{
      id: "abstract",
      title: abstract ? documentLabels(paper.original).abstract : "Front matter",
      start: abstractStart,
      end: sections[0]?.start ?? paper.original.length,
    }] : []),
    ...sections,
  ];
  paper.chapters.forEach((chapter, index) => {
    chapter.end =
      paper.chapters![index + 1]?.start ??
      (masked.indexOf("\\bibliography") >= 0
        ? masked.indexOf("\\bibliography")
        : paper.original.length);
  });
  return paper;
}

function parseBlocks(original: string): Block[] {
  const masked = maskComments(original);
  const blocks: Block[] = [];
  const bodyAt = masked.indexOf("\\begin{document}");
  if (bodyAt < 0) throw new Error("主文件中未找到 \\begin{document}");
  let chapter = "abstract";
  let chapterNumber = 0;
  const counters: Record<string, number> = {};
  function add(start: number, end: number, type: string) {
    while (start < end && /\s/.test(original[start])) start++;
    while (end > start && /\s/.test(original[end - 1])) end--;
    if (end <= start || !masked.slice(start, end).trim()) return;
    if (type === "paragraph" && isSourceMetadata(original.slice(start, end))) type = "metadata";
    const number = ["math", "figure", "table"].includes(type)
      ? (counters[type] = (counters[type] || 0) + 1)
      : undefined;
    blocks.push({
      id: "b" + String(blocks.length + 1).padStart(3, "0"),
      start,
      end,
      type,
      chapter,
      en: original.slice(start, end),
      zh: "",
      number,
    });
  }
  const title = command(original, "title");
  if (title) add(title.start, title.end, "title");
  let i = bodyAt + "\\begin{document}".length;
  const makeTitle = masked.indexOf("\\maketitle", i);
  if (makeTitle >= 0) i = makeTitle + "\\maketitle".length;
  else {
    const first =
      /\\begin\{abstract\}|\\section\*?\{|\\begin\{(?:IEEEkeywords|keywords)\}/.exec(
        masked.slice(i),
      );
    if (first) i += first.index;
  }
  const stop =
    /\\(?:bibliography|begin\{thebibliography\}|end\{document\})/.exec(
      masked.slice(i),
    );
  const end = stop ? i + stop.index : original.length;
  while (i < end) {
    if (/\s/.test(masked[i])) {
      i++;
      continue;
    }
    const layout =
      /^\\(?:maketitle|linenumbers|appendices|newpage|clearpage)\b/.exec(
        masked.slice(i),
      );
    if (layout) {
      i += layout[0].length;
      continue;
    }
    const heading =
      /^\\(section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\s*\{/.exec(
        masked.slice(i),
      );
    if (heading) {
      const value = group(original, i + heading[0].length - 1);
      if (value) {
        if (heading[1] === "section") chapter = "sec" + ++chapterNumber;
        add(
          value.start,
          value.end,
          heading[1] === "section" ? "section" : "subsection",
        );
        i = value.next;
        continue;
      }
    }
    const env = /^\\begin\{([^}]+)\}/.exec(masked.slice(i));
    if (env) {
      const close = "\\end{" + env[1] + "}";
      const closeAt = masked.indexOf(close, i + env[0].length);
      if (closeAt >= 0) {
        const type = /^figure/.test(env[1])
          ? "figure"
          : /^(table|longtable)/.test(env[1])
            ? "table"
            : /^(equation|align|gather|multline)/.test(env[1])
              ? "math"
              : /keywords/i.test(env[1])
                ? "keywords"
                : "paragraph";
        if (env[1] === "abstract" || type === "keywords")
          add(i + env[0].length, closeAt, type);
        else add(i, closeAt + close.length, type);
        i = closeAt + close.length;
        continue;
      }
    }
    const next =
      /\n\s*\n|\\(?:section|subsection|subsubsection)\*?\{|\\begin\{/.exec(
        masked.slice(i + 1, end),
      );
    const until = next ? i + 1 + next.index : end;
    add(i, until, "paragraph");
    i = until;
  }
  return blocks;
}

export function parseManuscript(
  original: string,
  filename: string,
  bib = "",
): Manuscript {
  const blocks = parseBlocks(original);
  const paper: Manuscript = {
    filename,
    original,
    bib,
    blocks,
    cites: citationNumbers([original]),
    refs: {},
    bibliography: parseBibliography(bib),
    textCoverageVersion: 1,
    importedAt: new Date().toISOString(),
  };
  paper.refs = currentReferences(paper);
  return enrichManuscript(paper);
}

function parseBibliography(bib: string): Manuscript["bibliography"] {
  const bibliography: Record<string, any> = {};
  for (const match of bib.matchAll(/@\w+\s*\{([^,]+),/g)) {
    const value = group(bib, match.index! + match[0].indexOf("{"));
    if (!value) continue;
    const entry: Record<string, string> = {};
    const body = bib.slice(match.index! + match[0].length, value.end);
    for (const field of body.matchAll(
      /(\w+)\s*=\s*(?:\{([^]*?)\}(?=\s*,|\s*$)|"([^"]*)"|(\d+))/g,
    ))
      entry[field[1].toLowerCase()] = sourceText(
        field[2] || field[3] || field[4],
      );
    bibliography[match[1].trim()] = entry;
  }
  return bibliography;
}

export function chapterSource(
  paper: Manuscript,
  state: DocState,
  chapterId: string,
) {
  if (chapterId === "references") return paper.bib;
  const chapter = paper.chapters?.find((item) => item.id === chapterId);
  if (!chapter) return "";
  let position = chapter.start;
  let text = "";
  for (const block of paper.blocks.filter(
    (item) => item.start >= chapter.start && item.end <= chapter.end,
  )) {
    text +=
      paper.original.slice(position, block.start) +
      (state.blocks[block.id]?.en ?? block.en);
    position = block.end;
  }
  return text + paper.original.slice(position, chapter.end);
}
