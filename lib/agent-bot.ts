type Message = {
  id: string;
  role: string;
  text?: string;
  streaming?: boolean;
  interrupted?: boolean;
  replySummary?: string;
  name?: string;
  status?: string;
};
export type BotState = "idle" | "loading" | "writing" | "orbit" | "radar" | "bouncing";

export const botStateLabels: Record<BotState, string> = {
  idle: "空闲",
  loading: "等待响应", writing: "正在回复", orbit: "Thinking", radar: "正在调用工具", bouncing: "有未读回复",
};

export function latestReply(items: Message[]) {
  return items.findLast(item => item.role === "assistant" && item.text?.trim() && !item.streaming && !item.interrupted);
}

export function latestTurnTool(items: Message[]) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.role === "user" || item.role === "error" || item.replySummary) break;
    if (item.role === "tool") return item;
  }
}

export function agentBotState({ items, running, sending, phase, unread }: {
  items: Message[]; running: boolean; sending?: boolean; phase: string; unread: boolean;
}): BotState {
  if (sending && !running) return "loading";
  if (running) {
    let lastUser = -1, lastTool = -1, lastText = -1;
    items.forEach((item, index) => {
      if (item.role === "user") lastUser = index;
      if (item.role === "tool") lastTool = index;
      if (item.role === "assistant" && item.text?.trim()) lastText = index;
    });
    // A tool chain includes the waiting/thinking gaps between its calls. Only
    // real reply text after the latest tool can end that visual state.
    if (lastTool > lastUser && lastTool > lastText) return "radar";
    if (lastText > lastUser && lastText > lastTool && (phase === "responding" || items[lastText].streaming)) return "writing";
    if (phase === "tool") return "radar";
    if (phase === "thinking") return "orbit";
    return "loading";
  }
  if (unread) return "bouncing";
  return "idle";
}

export type ReplySummary = { id: string; run_id?: unknown; latest_reply_id?: string | null };
export function unreadSessionIds(sessions: ReplySummary[], seen: Record<string, string>, current?: { id: string; replyId: string; running: boolean }) {
  const summaries = new Map(sessions.map(session => [session.id, session]));
  if (current?.id) {
    const previous = summaries.get(current.id);
    summaries.set(current.id, { ...previous, id: current.id, run_id: current.running, latest_reply_id: current.replyId || previous?.latest_reply_id });
  }
  return [...summaries.values()].filter(session => !session.run_id && session.latest_reply_id && seen[session.id] !== session.latest_reply_id).map(session => session.id);
}
