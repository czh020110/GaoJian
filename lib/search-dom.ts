const searchRoots = ":is([data-editor-root],[data-comparison-root])";
const ignoredText = "[hidden],[data-ignore],del,.katex-mathml,.annotation-pin,.math-revision-sign,.citation,.cross-ref";
const matchesHighlight = "search-matches";
const locateHighlight = "search-locate";

function rangesForMatches(root: HTMLElement, pattern: RegExp) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE)
        return (node as Element).matches(ignoredText) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const positions: { node: Text; offset: number }[] = [];
  let text = "";
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    const node = next as Text;
    for (let offset = 0; offset < node.length; offset++) {
      const character = node.data[offset];
      if (/\s/.test(character)) {
        if (!text || text.endsWith(" ")) continue;
        text += " ";
      } else text += character;
      positions.push({ node, offset });
    }
  }
  return [...text.matchAll(pattern)].map(match => {
    const ranges: Range[] = [];
    const end = match.index + match[0].length;
    for (let index = match.index; index < end;) {
      const { node, offset } = positions[index++];
      let last = offset;
      while (index < end && positions[index].node === node && positions[index].offset === last + 1)
        last = positions[index++].offset;
      const range = doc.createRange();
      range.setStart(node, offset);
      range.setEnd(node, last + 1);
      ranges.push(range);
    }
    return ranges;
  });
}

export function highlightSearchMatches(container: HTMLElement, pattern: RegExp) {
  const registry = CSS.highlights;
  if (!registry || typeof Highlight === "undefined") return;
  let frame = 0;
  const update = () => {
    frame = 0;
    const highlight = new Highlight();
    for (const root of container.querySelectorAll<HTMLElement>(searchRoots)) {
      if (root.closest(".comparison-removed-row")) continue;
      for (const ranges of rangesForMatches(root, pattern))
        for (const range of ranges) highlight.add(range);
    }
    registry.set(matchesHighlight, highlight);
  };
  const refresh = () => { if (!frame) frame = requestAnimationFrame(update); };
  const observer = new MutationObserver(refresh);
  observer.observe(container, { childList: true, characterData: true, subtree: true });
  refresh();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    registry.delete(matchesHighlight);
  };
}

export function locateSearchText(container: HTMLElement, blockId: string, lang: string, occurrence: number, pattern: RegExp) {
  const registry = CSS.highlights;
  const selector = `[data-block="${CSS.escape(blockId)}"][data-lang="${CSS.escape(lang)}"]${searchRoots}`;
  const deadline = performance.now() + 5000;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout>;
  let corrections = 0;

  function measure() {
    const cell = container.querySelector<HTMLElement>(selector);
    if (!cell || !cell.childNodes.length) return;
    const ranges = rangesForMatches(cell, pattern)[occurrence] || [];
    const target = ranges[0]?.getClientRects()[0] || cell.getBoundingClientRect();
    const view = container.getBoundingClientRect();
    const sticky = container.querySelector(".column-headings")?.getBoundingClientRect().height || 0;
    const top = view.top + sticky;
    return {
      ranges,
      visible: target.top >= top && target.top < view.bottom - 12,
      scrollTop: container.scrollTop + target.top - top - (view.bottom - top) / 2,
    };
  }

  function settle() {
    const location = measure();
    if (!location) { waitForText(); return; }
    if (!location.visible && corrections++ < 4) {
      container.scrollTo({ top: location.scrollTop, behavior: "instant" });
      waitForScroll();
      return;
    }
    container.removeEventListener("scroll", waitForScroll);
    if (!registry || typeof Highlight === "undefined" || !location.ranges.length) return;
    const highlight = new Highlight(...location.ranges);
    highlight.priority = 1;
    registry.set(locateHighlight, highlight);
    timer = setTimeout(() => registry.delete(locateHighlight), 1500);
  }

  function waitForScroll() {
    clearTimeout(timer);
    timer = setTimeout(settle, 120);
  }

  function waitForText() {
    const location = measure();
    if (!location) {
      if (performance.now() < deadline) frame = requestAnimationFrame(waitForText);
      return;
    }
    container.addEventListener("scroll", waitForScroll, { passive: true });
    const instant = window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      Math.abs(location.scrollTop - container.scrollTop) > 2500;
    container.scrollTo({ top: location.scrollTop, behavior: instant ? "instant" : "smooth" });
    waitForScroll();
  }

  frame = requestAnimationFrame(waitForText);
  return () => {
    container.removeEventListener("scroll", waitForScroll);
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    registry?.delete(locateHighlight);
  };
}
