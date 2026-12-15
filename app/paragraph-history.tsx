"use client";

import { useEffect, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { renderRevision } from "../lib/latex";
import type { ParagraphRevision } from "../lib/version-comparison";
import Modal from "./modal";

export default function ParagraphHistory({ url, displayNumber, onClose }: {
  url: string; displayNumber: string; onClose: () => void;
}) {
  const id = useId();
  const [entries, setEntries] = useState<ParagraphRevision[] | null>(null);
  const [expanded, setExpanded] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("段落历史读取失败");
        const history: ParagraphRevision[] = await response.json();
        if (controller.signal.aborted) return;
        setExpanded(history[0]?.version.id);
        setEntries(history);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [url, attempt]);

  return <Modal title={displayNumber ? `段落历史 · ${displayNumber}` : "段落历史"} className="paragraph-history-modal" onClose={onClose}>
    {failed ? <div className="paragraph-history-status" role="alert">
      <span>段落历史读取失败</span>
      <button type="button" className="btn" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>重试</button>
    </div> : !entries ? <p role="status">正在读取段落历史…</p> : !entries.length ?
      <p>暂无此段的手动保存改动。</p> :
      <ol className="paragraph-history-entries">
        {entries.map(({ version, comparedTo, baseline, content, context }) => {
          const open = expanded === version.id;
          const panelId = `${id}-${version.id}`;
          return <li key={version.id}>
            <button type="button" className="paragraph-history-entry" aria-expanded={open} aria-controls={panelId}
              onClick={() => setExpanded(open ? undefined : version.id)}>
              <ChevronRight size={14} aria-hidden="true" />
              <span>{version.number && <b>{version.number}</b>}{version.label}</span>
              <time dateTime={version.createdAt}>{new Date(version.createdAt).toLocaleString("zh-CN", {
                year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
              })}</time>
            </button>
            <div id={panelId} hidden={!open}>
              {open && <>
                <div className="paragraph-history-baseline">与 {comparedTo} 对照</div>
                <div className="history-row paragraph-history-diff">
                  {([['en', '英文原文'], ['zh', '中文对照']] as const).map(([lang, label]) => <div className={`history-cell ${lang}`} key={lang}>
                    <h3>{label}</h3>
                    <div className="rich-content type-paragraph" lang={lang === "en" ? "en" : "zh-CN"}
                      dangerouslySetInnerHTML={{ __html: renderRevision(content[lang], baseline[lang], "paragraph", context, undefined, true, {
                        base: baseline.changeTracking?.[lang], current: content.changeTracking?.[lang], updatedAt: content.updatedAt,
                        humanAttributionOnly: context.humanAttributionOnly,
                      }) }} />
                  </div>)}
                </div>
              </>}
            </div>
          </li>;
        })}
      </ol>}
  </Modal>;
}
