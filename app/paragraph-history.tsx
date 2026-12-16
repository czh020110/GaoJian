"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { mountPaperFigures } from "../lib/paper-figures";
import { renderHistoricalBlock } from "../lib/review-render";
import type { Lang } from "../lib/types";
import type { BlockRevision } from "../lib/version-comparison";
import Modal from "./modal";
import { SourceComparison } from "./version-review";

function HistoryCell({ entry, lang, showDiff }: { entry: BlockRevision; lang: Lang; showDiff: boolean }) {
  const element = useRef<HTMLDivElement>(null);
  const { block, content, baseline } = entry;
  const label = lang === "en" ? "英文原文" : "中文对照";
  useEffect(() => {
    const root = element.current;
    if (!root) return;
    const { content, context, baselineAssets } = entry;
    const selectedContext = showDiff && !content[lang] && baselineAssets
      ? { ...context, assetEndpoint: baselineAssets.assetEndpoint, assetId: baselineAssets.assetId }
      : context;
    renderHistoricalBlock(root, entry, lang, selectedContext, [], showDiff);
    return mountPaperFigures(root);
  }, [entry, lang, showDiff]);

  return <div className={`history-cell ${lang}`}>
    <h3>{label}</h3>
    <div ref={element} className={`rich-content type-${block.type}`} lang={lang === "en" ? "en" : "zh-CN"} contentEditable={false} />
    {block.type !== "paragraph" && baseline[lang] !== content[lang] && (showDiff || content[lang]) &&
      <SourceComparison title={label + " LaTeX"} before={showDiff ? baseline[lang] : content[lang]} after={content[lang]} diff={showDiff} initiallyOpen />}
  </div>;
}

export default function BlockHistory({ url, displayNumber, label, onClose }: {
  url: string; displayNumber: string; label: string; onClose: () => void;
}) {
  const id = useId();
  const [entries, setEntries] = useState<BlockRevision[] | null>(null);
  const [expanded, setExpanded] = useState<string>();
  const [showDiff, setShowDiff] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("区块历史读取失败");
        const history: BlockRevision[] = await response.json();
        if (controller.signal.aborted) return;
        setExpanded(history[0]?.version.id);
        setEntries(history);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [url, attempt]);

  const title = `${label}历史`;
  return <Modal title={displayNumber ? `${title} · ${displayNumber}` : title} className="paragraph-history-modal" onClose={onClose}
    headerActions={<button type="button" className={"diff-toggle" + (showDiff ? " on" : "")} aria-pressed={showDiff}
      onClick={() => setShowDiff(value => !value)}>
      <span className="toggle-dot" aria-hidden="true" />显示修改
    </button>}>
    {failed ? <div className="paragraph-history-status" role="alert">
      <span>{title}读取失败</span>
      <button type="button" className="btn" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>重试</button>
    </div> : !entries ? <p role="status">正在读取{title}…</p> : !entries.length ?
      <p>暂无此{label}的手动保存改动。</p> :
      <ol className="paragraph-history-entries">
        {entries.map(entry => {
          const { version, comparedTo } = entry;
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
                {showDiff && <div className="paragraph-history-baseline">与 {comparedTo} 对照</div>}
                <div className="history-row paragraph-history-diff">
                  <HistoryCell entry={entry} lang="en" showDiff={showDiff} />
                  <HistoryCell entry={entry} lang="zh" showDiff={showDiff} />
                </div>
              </>}
            </div>
          </li>;
        })}
      </ol>}
  </Modal>;
}
