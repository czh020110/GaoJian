"use client";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, LoaderCircle, TriangleAlert } from "lucide-react";

function copyWithSelection(text: string, button: HTMLButtonElement) {
  const focused = document.activeElement as HTMLElement | null;
  const selection = window.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
    : [];
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  // Keep the selection inside the dialog's focus boundary when copying from one.
  const container = (button.isConnected ? button : focused)?.closest('[aria-modal="true"]') ?? document.body;
  container.appendChild(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand("copy")) throw new Error("复制失败");
  } finally {
    field.remove();
    focused?.focus({ preventScroll: true });
    selection?.removeAllRanges();
    ranges.forEach((range) => selection?.addRange(range));
  }
}

export default function CopyButton({ text, label = "复制源码" }: { text: string; label?: string }) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const latest = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  latest.current = text;

  useEffect(() => {
    setStatus("idle");
    return () => clearTimeout(timer.current);
  }, [text]);

  async function copy(button: HTMLButtonElement) {
    const value = text;
    setStatus("copying");
    try {
      try {
        if (!navigator.clipboard?.writeText) throw new Error("使用选区复制");
        await navigator.clipboard.writeText(value);
      } catch {
        copyWithSelection(value, button);
      }
      if (latest.current !== value) return;
      setStatus("copied");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setStatus("idle"), 1800);
    } catch {
      if (latest.current === value) setStatus("error");
    }
  }

  const Icon = status === "copied" ? Check : status === "copying" ? LoaderCircle : status === "error" ? TriangleAlert : Copy;
  return (
    <button type="button" className="btn source-copy" aria-label={label}
      data-status={status} disabled={status === "copying"} onClick={event => void copy(event.currentTarget)}>
      <Icon size={13} strokeWidth={1.75} className={status === "copying" ? "spin" : undefined} />
      <span aria-live="polite">{status === "copied" ? "已复制" : status === "error" ? "复制失败" : label}</span>
    </button>
  );
}
