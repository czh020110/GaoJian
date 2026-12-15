"use client";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { visibleSectionStatuses, visibleSectionStatusTypes, type OutlineEntry, type SectionStatus } from "../lib/section-navigation";

export function SectionStatusLegend({ showComments, showAi }: { showComments: boolean; showAi?: boolean }) {
  return <ul className="section-status-legend" role="list" aria-label="目录圆点图例">
    {visibleSectionStatusTypes(showComments, showAi).map(item => <li key={item.key} title={item.label}>
      <i className={"chapter-status-dot status-" + item.key} aria-hidden="true" />
      {item.legendLabel}
    </li>)}
  </ul>;
}

export function SectionStatusDots({ status, showComments, nativeTooltip = true }: { status?: SectionStatus; showComments: boolean; nativeTooltip?: boolean }) {
  if (!status) return null;
  const items = visibleSectionStatuses(status, showComments);
  if (!items.length) return null;
  const label = items.map(item => `${item.label} · ${status[item.key]}`).join("\n");
  return <span className="chapter-status-dots" role="img" aria-label={label} title={nativeTooltip ? label : undefined}>
    {items.map(item => <i key={item.key} className={"chapter-status-dot status-" + item.key} data-status={item.key} aria-hidden="true" />)}
  </span>;
}

export default function SectionNavigation({ entries, scroller, blockStatuses, showComments, onNavigate }: {
  entries: OutlineEntry[];
  scroller: RefObject<HTMLDivElement | null>;
  blockStatuses: Record<string, SectionStatus>;
  showComments: boolean;
  onNavigate?: (entry: OutlineEntry) => boolean | void;
}) {
  const [active, setActive] = useState(entries[0]?.id || "");
  const [focused, setFocused] = useState("");
  const [hovered, setHovered] = useState<{ entry: OutlineEntry; top: number; left: number } | null>(null);
  const rail = useRef<HTMLElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const targets = useRef<{ entry: OutlineEntry; offset: number }[]>([]);
  const key = JSON.stringify(entries);

  useEffect(() => { setHovered(null); }, [key]);

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    let frame = 0;
    const position = () => {
      frame = 0;
      const line = root.scrollTop + (root.querySelector(".column-headings, .history-column-headings")?.getBoundingClientRect().height || 0) + 32;
      let current = targets.current[0]?.entry.id || "";
      for (const target of targets.current) {
        if (target.offset > line) break;
        current = target.entry.id;
      }
      setActive(current);
    };
    const measure = () => {
      const top = root.getBoundingClientRect().top;
      targets.current = entries.flatMap(entry => {
        const element = root.querySelector<HTMLElement>("#" + CSS.escape(entry.targetId));
        return element ? [{ entry, offset: element.getBoundingClientRect().top - top + root.scrollTop }] : [];
      });
      position();
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(position); };
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    for (const child of root.children) resize.observe(child);
    measure();
    root.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      root.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
    };
  }, [key, scroller]);

  useEffect(() => {
    const parent = rail.current?.querySelector(".section-ticks");
    const tick = rail.current?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!parent || !tick) return;
    const list = parent.getBoundingClientRect(), item = tick.getBoundingClientRect();
    if (item.top < list.top || item.bottom > list.bottom) parent.scrollTop += item.top - list.top - list.height / 2;
  }, [active]);

  useEffect(() => {
    const close = () => setHovered(null);
    window.addEventListener("resize", close);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("resize", close); window.removeEventListener("keydown", onKey); };
  }, []);

  useLayoutEffect(() => {
    if (!hovered || !tooltip.current) return;
    const box = tooltip.current.getBoundingClientRect();
    tooltip.current.style.top = Math.max(8, Math.min(hovered.top - box.height / 2, window.innerHeight - box.height - 8)) + "px";
    tooltip.current.style.left = Math.max(8, Math.min(hovered.left, window.innerWidth - box.width - 8)) + "px";
  }, [hovered]);

  function preview(entry: OutlineEntry, button: HTMLButtonElement) {
    const box = button.getBoundingClientRect();
    setHovered({ entry, top: box.top + box.height / 2, left: box.right + 12 });
  }
  function jump(entry: OutlineEntry) {
    if (onNavigate?.(entry)) {
      setActive(entry.id);
      setHovered(null);
      return;
    }
    const root = scroller.current;
    const element = root?.querySelector<HTMLElement>("#" + CSS.escape(entry.targetId));
    if (!element || !root) return;
    const sticky = root.querySelector(".column-headings, .history-column-headings")?.getBoundingClientRect().height || 0;
    root.scrollTo({ top: element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - sticky - 20,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    setActive(entry.id);
    setHovered(null);
  }
  if (entries.length < 2) return null;
  const tabStop = entries.find(entry => entry.id === (focused || active))?.id ?? entries[0].id;
  const hoveredStatus = hovered?.entry.blockId ? blockStatuses[hovered.entry.blockId] : undefined;
  const hoveredItems = visibleSectionStatuses(hoveredStatus, showComments);
  return <nav className="section-navigation" aria-label="本节分级导航" ref={rail}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(""); }}>
    <div className="section-ticks" onMouseLeave={() => setHovered(null)} onScroll={() => setHovered(null)}>
      {entries.map(entry => {
        const status = entry.blockId ? blockStatuses[entry.blockId] : undefined;
        const description = visibleSectionStatuses(status, showComments).map(item => `${item.label} · ${status![item.key]}`).join("，");
        return <button key={entry.id} className={"section-tick tick-" + entry.kind + " tick-level-" + entry.level}
        data-block-id={entry.blockId}
        tabIndex={entry.id === tabStop ? 0 : -1}
        aria-label={(entry.kind === "block" ? "定位段落：" : "定位标题：") + [...entry.parents, entry.title].join(" / ") + (entry.preview ? " · " + entry.preview : "") + (description ? "；" + description : "")}
        aria-current={active === entry.id ? "location" : undefined}
        aria-describedby={hovered?.entry.id === entry.id ? "section-navigation-tooltip" : undefined}
        onMouseEnter={event => preview(entry, event.currentTarget)}
        onFocus={event => { setFocused(entry.id); preview(entry, event.currentTarget); }}
        onBlur={() => setHovered(null)} onClick={() => jump(entry)}
        onKeyDown={event => {
          const buttons = [...(rail.current?.querySelectorAll<HTMLButtonElement>("button") || [])];
          const index = buttons.indexOf(event.currentTarget);
          const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
          if (next !== null) { event.preventDefault(); buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus(); }
        }}><span className="section-tick-bar" aria-hidden="true"><span className="section-tick-line" /></span><SectionStatusDots status={status} showComments={showComments} nativeTooltip={false} /></button>;
      })}
    </div>
    {hovered && createPortal(<div className="section-navigation-tooltip" id="section-navigation-tooltip" role="tooltip" ref={tooltip} style={{ top: hovered.top, left: hovered.left }}>
      {hovered.entry.parents.length > 0 && <span>{hovered.entry.parents.join(" / ")}</span>}
      <strong>{hovered.entry.title}</strong>
      {hovered.entry.preview && <p>{hovered.entry.preview}</p>}
      {hoveredItems.length > 0 && <ul className="section-navigation-statuses">
        {hoveredItems.map(item => <li key={item.key}><i className={"chapter-status-dot status-" + item.key} aria-hidden="true" /><span>{item.label}</span><b>{hoveredStatus![item.key]}</b></li>)}
      </ul>}
    </div>, document.body)}
  </nav>;
}
