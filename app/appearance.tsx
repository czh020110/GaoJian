"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Modal from "./modal";
import { Check, Monitor, Moon, Palette, Sun } from "lucide-react";
import { DEFAULT_WORKSPACE, workspacePath } from "../lib/workspaces";
import {
  defaultAppearance,
  lightBackgrounds,
  darkBackgrounds,
  foregrounds,
  validAppearance,
  type Appearance,
} from "../lib/appearance";

export default function AppearanceSettings({ workspaceId, userId = "1" }: { workspaceId: string; userId?: string }) {
  const cacheKey = userId === "1" ? (workspaceId === DEFAULT_WORKSPACE ? "gaojian-appearance" : "gaojian-appearance-" + workspaceId) : "gaojian-appearance-" + userId + "-" + workspaceId;
  const endpoint = workspacePath("/api/preferences", workspaceId);
  const [value, setValue] = useState(defaultAppearance);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("正在读取设置…");
  const current = useRef(defaultAppearance);
  const pending = useRef(false);
  const sync = useRef<() => void>(() => {});

  function cache() {
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ value: current.current, pending: pending.current }));
    } catch {}
  }

  function choose(change: Partial<Appearance>) {
    current.current = { ...current.current, ...change };
    pending.current = true;
    setValue(current.current);
    setStatus("正在保存…");
    cache();
  }

  useEffect(() => {
    let disposed = false, busy = false, read = false;
    try {
      const saved = JSON.parse(localStorage.getItem(cacheKey) || "null");
      if (validAppearance(saved?.value)) {
        current.current = { ...defaultAppearance, ...saved.value };
        pending.current = !!saved.pending;
      } else if (userId === "1" && workspaceId === DEFAULT_WORKSPACE) {
        const legacy = JSON.parse(localStorage.getItem("pi-maf-preferences") || "{}");
        if (legacy.dark) current.current = { ...defaultAppearance, theme: "dark" };
      }
      setValue(current.current);
    } catch {}

    async function synchronize() {
      if (busy || disposed) return;
      busy = true;
      let changedWhileSaving = false;
      try {
        if (!read) {
          const response = await fetch(endpoint, { cache: "no-store" });
          if (!response.ok) throw new Error();
          const remote = await response.json();
          if (!pending.current && remote.configured && validAppearance(remote.appearance)) {
            current.current = { ...defaultAppearance, ...remote.appearance };
            if (!disposed) setValue(current.current);
          }
          if (!remote.configured) pending.current = true;
          read = true;
        }
        if (pending.current) {
          const sent = JSON.stringify(current.current);
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: sent,
            keepalive: true,
          });
          if (!response.ok) throw new Error();
          changedWhileSaving = sent !== JSON.stringify(current.current);
          pending.current = changedWhileSaving;
        }
        cache();
        if (!disposed) setStatus(pending.current ? "正在保存…" : "已保存");
      } catch {
        if (!disposed) setStatus("连接恢复后自动重试");
      } finally {
        busy = false;
        if (changedWhileSaving && !disposed) void synchronize();
      }
    }
    sync.current = () => void synchronize();
    void synchronize();
    const retry = setInterval(() => {
      if (!read || pending.current) void synchronize();
    }, 5000);
    window.addEventListener("online", sync.current);
    return () => {
      disposed = true;
      clearInterval(retry);
      window.removeEventListener("online", sync.current);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = value.theme === "system" ? media.matches ? "dark" : "light" : value.theme;
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.background = theme === "light" ? value.lightBackground : value.darkBackground;
      document.documentElement.dataset.foreground = value.foreground || "auto";
    };
    apply();
    if (value.theme === "system") media.addEventListener("change", apply);
    const timer = setTimeout(() => sync.current(), 300);
    return () => { clearTimeout(timer); media.removeEventListener("change", apply); };
  }, [value]);

  return (
    <>
      <button className="icon-btn appearance-btn" title="外观设置" aria-label="外观设置" onClick={() => setOpen(true)}>
        <Palette size={16} strokeWidth={1.75} />
      </button>
      {open && createPortal(
        <Modal title="外观设置" className="appearance-modal" onClose={() => setOpen(false)}>
            <div className="appearance-modes" role="group" aria-label="颜色模式">
              <button aria-pressed={value.theme === "light"} onClick={() => choose({ theme: "light" })}><Sun size={15} strokeWidth={1.75} />浅色</button>
              <button aria-pressed={value.theme === "dark"} onClick={() => choose({ theme: "dark" })}><Moon size={15} strokeWidth={1.75} />深色</button>
              <button aria-pressed={value.theme === "system"} onClick={() => choose({ theme: "system" })}><Monitor size={15} strokeWidth={1.75} />系统</button>
            </div>
            {(["light", "dark"] as const).map((mode) => (
              <fieldset key={mode}>
                <legend>{mode === "light" ? "浅色背景" : "深色背景"}</legend>
                <div className="appearance-swatches">
                  {(mode === "light" ? lightBackgrounds : darkBackgrounds).map((background) => {
                    const key = mode === "light" ? "lightBackground" : "darkBackground";
                    const selected = value[key] === background.id;
                    return (
                      <button key={background.id} aria-label={`${mode === "light" ? "浅色" : "深色"}背景 ${background.name}`} aria-pressed={selected} onClick={() => choose({ [key]: background.id })}>
                        <span className="appearance-color" style={{ backgroundColor: background.color }}>
                          {selected && <Check size={17} strokeWidth={2} style={{ color: mode === "light" ? "#303030" : "#ededed" }} />}
                        </span>
                        <span>{background.name}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))}
            <fieldset>
              <legend>前景文字</legend>
              <div className="appearance-foregrounds">
                {foregrounds.map((foreground) => (
                  <button
                    key={foreground.id}
                    data-tone={foreground.id}
                    aria-label={`文字色调 ${foreground.name}`}
                    aria-pressed={(value.foreground || "auto") === foreground.id}
                    onClick={() => choose({ foreground: foreground.id })}
                  >
                    <span aria-hidden="true">Aa</span>
                    <span>{foreground.name}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <footer role="status">{status}</footer>
        </Modal>, document.body,
      )}
    </>
  );
}
