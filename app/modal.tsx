"use client";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

const modalStack: HTMLElement[] = [];
const focusable = "a[href],button,input,select,textarea,summary,[contenteditable=true],[tabindex]";

function tabStops(modal: HTMLElement) {
  return [...modal.querySelectorAll<HTMLElement>(focusable)].filter(element =>
    !element.matches(":disabled,[tabindex='-1']") &&
    !element.closest("[inert],[hidden]") &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible",
  );
}

export default function Modal({
  title, children, onClose, closeOnBackdrop = true, closeDisabled = false, wide = false, headerActions, className = "",
}: {
  title: ReactNode;
  children: ReactNode;
  onClose?: () => void;
  closeOnBackdrop?: boolean;
  closeDisabled?: boolean;
  wide?: boolean;
  headerActions?: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  const dismiss = closeDisabled ? undefined : onClose;
  const close = useRef(dismiss);
  useLayoutEffect(() => { close.current = dismiss; }, [dismiss]);
  useLayoutEffect(() => {
    const modal = ref.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isTop = () => modalStack.at(-1) === modal;
    const focusInitial = () => {
      const stops = tabStops(modal);
      (stops.find(element => element.hasAttribute("data-dialog-autofocus")) || stops[0] || modal)
        .focus({ preventScroll: true });
    };
    modalStack.push(modal);
    if (!modal.contains(opener)) focusInitial();
    function keydown(event: KeyboardEvent) {
      if (!isTop() || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current?.();
      }
      if (event.key !== "Tab") return;
      const stops = tabStops(modal);
      const active = document.activeElement;
      const index = active instanceof HTMLElement ? stops.indexOf(active) : -1;
      if (!stops.length || index < 0 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
        event.preventDefault();
        (stops[event.shiftKey ? stops.length - 1 : 0] || modal).focus();
      }
    }
    function focusin(event: FocusEvent) {
      if (isTop() && event.target instanceof Node && !modal.contains(event.target)) focusInitial();
    }
    document.addEventListener("keydown", keydown);
    document.addEventListener("focusin", focusin);
    return () => {
      const wasTop = isTop();
      modalStack.splice(modalStack.indexOf(modal), 1);
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("focusin", focusin);
      if (wasTop && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (closeOnBackdrop) dismiss?.();
    }}>
      <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={"modal " + (wide ? "wide " : "") + className}>
        <header>
          <h2 id={titleId}>{title}</h2>
          <div className="modal-header-actions">
            {headerActions}
            {onClose && <button type="button" className="icon-btn" aria-label="关闭对话框" disabled={closeDisabled} onClick={dismiss}>
              <X size={17} strokeWidth={1.75} />
            </button>}
          </div>
        </header>
        {children}
      </section>
    </div>
  );
}
