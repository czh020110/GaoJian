import { annotationRange, type TextAnchor } from "./annotation-dom";

type Rect = { left: number; right: number; top: number; bottom: number };
type Size = { width: number; height: number };
export type AnnotationDraftAnchor = TextAnchor & { blockId: string; lang: "en" | "zh"; anchorSource?: string };
const margin = 12, gap = 9;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));

export function annotationPopoverPosition(rects: Rect[], size: Size, bounds: Rect, keepVisible: boolean) {
  if (!rects.length || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return null;
  const visible = rects.filter(rect => rect.bottom > bounds.top && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right);
  if (!visible.length && !keepVisible) return null;
  const first = (visible.length ? visible : rects)[0];
  const last = (visible.length ? visible : rects).at(-1)!;
  const minTop = bounds.top + margin, maxBottom = bounds.bottom - margin;
  const below = last.bottom + gap, above = first.top - gap - size.height;
  const top = below + size.height <= maxBottom ? below
    : above >= minTop ? above
    : maxBottom - last.bottom >= first.top - minTop ? below : above;
  return {
    left: clamp(last.left, bounds.left + margin, bounds.right - margin - size.width),
    top: clamp(top, minTop, maxBottom - size.height),
  };
}

// This owns geometry only. Scrolling never updates React's draft text or moves
// keyboard focus, and multiple scroll events are measured once per frame.
export function followAnnotationPopover(popover: HTMLElement, viewport: HTMLElement, anchor: AnnotationDraftAnchor, keepVisible: boolean) {
  const document = popover.ownerDocument;
  const window = document.defaultView;
  if (!window) return () => {};
  let frame = 0, dirty = true, stopped = false;
  let root: HTMLElement | null = null, range: Range | null = null;
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedule());
  const update = () => {
    frame = 0;
    if (stopped) return;
    if (!root?.isConnected || !viewport.contains(root)) {
      if (root) resize?.unobserve(root);
      root = Array.from(viewport.querySelectorAll<HTMLElement>("[data-editor-root]"))
        .find(element => element.dataset.block === anchor.blockId && element.dataset.lang === anchor.lang) || null;
      if (root) resize?.observe(root);
      dirty = true;
    }
    if (dirty) {
      range = root ? annotationRange(root, anchor) : null;
      dirty = false;
    }
    if (!range || !root) { popover.style.visibility = "hidden"; return; }
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
    const view = viewport.getBoundingClientRect(), visual = window.visualViewport;
    const bounds = {
      left: Math.max(view.left, visual?.offsetLeft || 0),
      top: Math.max(view.top, visual?.offsetTop || 0),
      right: Math.min(view.right, (visual?.offsetLeft || 0) + (visual?.width ?? window.innerWidth)),
      bottom: Math.min(view.bottom, (visual?.offsetTop || 0) + (visual?.height ?? window.innerHeight)),
    };
    popover.style.maxWidth = Math.max(0, bounds.right - bounds.left - margin * 2) + "px";
    popover.style.maxHeight = Math.max(0, bounds.bottom - bounds.top - margin * 2) + "px";
    const position = annotationPopoverPosition(rects, { width: popover.offsetWidth, height: popover.offsetHeight }, bounds, keepVisible);
    if (!position) { popover.style.visibility = "hidden"; return; }
    popover.style.left = position.left + "px";
    popover.style.top = position.top + "px";
    popover.style.visibility = "visible";
  };
  function schedule() {
    if (!frame && !stopped) frame = window!.requestAnimationFrame(update);
  }
  const mutation = new MutationObserver(() => { dirty = true; schedule(); });
  mutation.observe(viewport, { childList: true, characterData: true, subtree: true });
  resize?.observe(viewport);
  resize?.observe(popover);
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  document.addEventListener("load", schedule, true);
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);
  update();
  return () => {
    stopped = true;
    if (frame) window.cancelAnimationFrame(frame);
    mutation.disconnect();
    resize?.disconnect();
    document.removeEventListener("scroll", schedule, true);
    document.removeEventListener("load", schedule, true);
    window.removeEventListener("resize", schedule);
    window.visualViewport?.removeEventListener("resize", schedule);
    window.visualViewport?.removeEventListener("scroll", schedule);
  };
}
