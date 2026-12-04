"use client";

import { memo, useId, useState } from "react";
import { Check, ChevronDown, CircleAlert } from "lucide-react";

type Message = { id: string; role: string };
type MessageGroup<T> = { kind: "tools"; id: string; items: T[] } | { kind: "message"; id: string; item: T };

export function groupAgentMessages<T extends Message>(items: T[]): MessageGroup<T>[] {
  const groups: MessageGroup<T>[] = [];
  for (const item of items) {
    const previous = groups[groups.length - 1];
    if (item.role !== "tool") groups.push({ kind: "message", id: item.id, item });
    else if (previous?.kind === "tools") previous.items.push(item);
    else groups.push({ kind: "tools", id: item.id, items: [item] });
  }
  return groups;
}

type ToolStep = {
  id: string;
  name: string;
  status?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  createdAt?: string;
};

export function formatToolName(name?: string) {
  return (name || "").split(/[\s_-]+/).filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ") || "工具调用";
}

const statusLabels = {
  running: "进行中",
  error: "执行失败",
  completed: "已完成",
};

function toolStatus(item: ToolStep) {
  return item.status === "running" || item.status === "error" ? item.status : "completed";
}

function ToolStatus({ item }: { item: ToolStep }) {
  const status = toolStatus(item);
  const stamp = item.createdAt ? new Date(item.createdAt) : null;
  return <>
    {statusLabels[status]}
    {status === "completed" && stamp && Number.isFinite(stamp.getTime()) && <>
      ，<time dateTime={item.createdAt} title={stamp.toLocaleString("zh-CN")}>{stamp.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</time>
    </>}
  </>;
}

function stepDescription(args: ToolStep["args"]) {
  if (!args) return "";
  const patches = Array.isArray(args.patches) ? args.patches : [];
  const languages = [...new Set([args.language, ...patches.map(patch => patch?.language)])]
    .filter(language => language === "en" || language === "zh")
    .map(language => language === "en" ? "英文" : "中文");
  const blocks = [...new Set([args.block_id, ...(Array.isArray(args.block_ids) ? args.block_ids : []), ...patches.map(patch => patch?.block_id)])]
    .filter((id): id is string => typeof id === "string" && !!id);
  return [
    patches.length ? patches.length + " 处修改" : "",
    languages.join(" / "),
    blocks.length ? blocks.slice(0, 3).join("、") + (blocks.length > 3 ? " 等 " + blocks.length + " 个段落" : "") : "",
    typeof args.chapter === "string" ? args.chapter : "",
    typeof args.path === "string" ? args.path : "",
  ].filter(Boolean).join(" · ");
}

const ToolCallDetails = memo(function ToolCallDetails({ item, position }: { item: ToolStep; position?: number }) {
  return (
    <div className="agent-step-call">
      {position !== undefined && <div className="agent-step-call-label">第 {position} 次 · <ToolStatus item={item} /></div>}
      <pre>{JSON.stringify({ arguments: item.args, result: item.result }, null, 2)}</pre>
    </div>
  );
});

function TimelineStep({ calls }: { calls: ToolStep[] }) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const item = calls[calls.length - 1];
  const status = toolStatus(item);
  const repeated = calls.length > 1;
  const description = repeated ? "" : stepDescription(item.args);

  return (
    <li className="agent-step" data-status={status}>
      <button type="button" className="agent-step-summary" aria-expanded={expanded} aria-controls={detailId}
        onClick={() => setExpanded(value => !value)}>
        <span className="agent-step-marker" aria-hidden="true">
          {status === "running" ? <span className="agent-step-dot" /> : status === "error" ? <CircleAlert size={15} strokeWidth={1.75} /> : <Check size={15} strokeWidth={1.85} />}
        </span>
        <span className="agent-step-copy">
          <span className="agent-step-heading">
            <span className="agent-step-title">
              {formatToolName(item.name)}{repeated && <> <span className="agent-step-count">× {calls.length}</span></>}
            </span>
            <span className="agent-step-meta">
              <span aria-hidden="true">· </span>
              <ToolStatus item={item} />
            </span>
          </span>
          {description && <span className="agent-step-description">{description}</span>}
        </span>
        <ChevronDown className="agent-step-chevron" size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <div className="agent-step-detail" id={detailId} data-expanded={expanded} aria-hidden={!expanded} inert={!expanded}>
        <div>
          <div className="agent-step-calls">
            {calls.map((call, index) => <ToolCallDetails key={call.id} item={call} position={repeated ? index + 1 : undefined} />)}
          </div>
        </div>
      </div>
    </li>
  );
}

export default memo(function AgentTimeline({ items }: { items: ToolStep[] }) {
  const groups: ToolStep[][] = [];
  for (const item of items) {
    const previous = groups[groups.length - 1];
    if (previous && previous[0].name === item.name) previous.push(item);
    else groups.push([item]);
  }
  return <ol className="agent-timeline" aria-label="Agent 处理步骤">{groups.map(calls => <TimelineStep key={calls[0].id} calls={calls} />)}</ol>;
});
