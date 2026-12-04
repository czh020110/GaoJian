"use client";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, GitCompareArrows, LoaderCircle } from "lucide-react";
import type { VersionChoice } from "../lib/version-comparison";

type Props = {
  versions: VersionChoice[];
  selected: VersionChoice | null;
  loading: boolean;
  baselineLabel: string;
  onSelect: (id: string) => void;
};
type Position = { left: number; top: number; width: number; maxHeight: number; above: boolean };
const date = (value: string) => new Date(value).toLocaleString("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export default function VersionComparisonPicker({ versions, selected, loading, baselineLabel, onSelect }: Props) {
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const [position, setPosition] = useState<Position | null>(null);
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const listId = "version-comparison-" + useId();
  const value = selected?.id || "LAST";
  const options = useMemo(() => {
    const history = selected && !versions.some(version => version.id === selected.id) ? [selected, ...versions] : versions;
    return [{ id: "LAST", label: "最近保留版本", createdAt: "" }, ...history];
  }, [versions, selected]);

  function show() {
    setActive(Math.max(0, options.findIndex(option => option.id === value)));
    setOpen(true);
  }
  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    setOpen(false);
    onSelect(option.id);
    trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) { setPosition(null); return; }
    const place = () => {
      if (!trigger.current || !menu.current) return;
      const rect = trigger.current.getBoundingClientRect();
      const width = Math.min(312, window.innerWidth - 24);
      const below = window.innerHeight - rect.bottom - 20, above = rect.top - 20;
      const flip = below < 200 && above > below;
      const maxHeight = Math.max(60, Math.min(360, flip ? above : below));
      const next = {
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        top: flip ? Math.max(12, rect.top - 8 - Math.min(menu.current.scrollHeight, maxHeight)) : rect.bottom + 8,
        width, maxHeight, above: flip,
      };
      setPosition(previous => previous && Object.keys(next).every(key => previous[key as keyof Position] === next[key as keyof Position]) ? previous : next);
    };
    const scroll = (event: Event) => { if (!menu.current?.contains(event.target as Node)) place(); };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", scroll, true); };
  }, [open, options.length, selected?.label]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const item = menu.current.querySelector<HTMLElement>(`[data-option-index="${active}"]`);
    if (!item) return;
    const list = menu.current;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [open, active, position]);

  return <>
    <button ref={trigger} type="button" role="combobox" aria-label="版本对比基准"
      aria-expanded={open} aria-controls={open ? listId : undefined} aria-haspopup="listbox"
      aria-activedescendant={open ? listId + "-" + active : undefined} aria-busy={loading}
      className={"version-compare-control" + (selected ? " selected" : "")}
      title={"版本对比 · " + baselineLabel}
      onClick={() => open ? setOpen(false) : show()}
      onBlur={() => setOpen(false)}
      onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault(); event.stopPropagation();
          if (!open) show();
          else setActive(index => (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
        } else if (open && (event.key === "Home" || event.key === "End")) {
          event.preventDefault(); setActive(event.key === "Home" ? 0 : options.length - 1);
        } else if (open && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault(); choose(active);
        } else if (open && event.key === "Escape") {
          event.preventDefault(); event.stopPropagation(); setOpen(false);
        } else if (event.key === "Tab") setOpen(false);
      }}>
      <GitCompareArrows size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="version-compare-label">版本对比</span>
      <span className="version-compare-value">{selected?.label || "最近保留版本"}</span>
      {loading ? <LoaderCircle className="spin" size={13} strokeWidth={1.75} aria-hidden="true" />
        : <ChevronDown className="version-compare-chevron" size={13} strokeWidth={1.75} aria-hidden="true" />}
    </button>
    {open && createPortal(<div ref={menu} id={listId} role="listbox" aria-label="选择版本对比基准"
      className={"version-comparison-menu" + (position?.above ? " above" : "")}
      style={{ left: position?.left, top: position?.top, width: position?.width, maxHeight: position?.maxHeight,
        visibility: position ? "visible" : "hidden" }}>
      {options.map((option, index) => <button type="button" role="option" tabIndex={-1}
        id={listId + "-" + index} key={option.id} data-option-index={index}
        aria-selected={value === option.id} data-active={active === index}
        className={"version-comparison-option" + (index === 0 ? " last" : "")}
        title={option.label} onPointerMove={() => setActive(index)}
        onPointerDown={event => event.preventDefault()} onClick={() => choose(index)}>
        <span className="version-comparison-check" aria-hidden="true">{value === option.id && <Check size={14} strokeWidth={1.85} />}</span>
        <span className="version-comparison-option-text"><strong>{option.label}</strong>
          {option.createdAt && <time dateTime={option.createdAt}>{date(option.createdAt)}</time>}</span>
      </button>)}
    </div>, document.body)}
  </>;
}
