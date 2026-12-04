// Next's bundles and the HTTP entry point must share the same live event bus.
const state = globalThis.__gaojianAgentEvents ||= { listeners: new Map(), activity: new Map() };

export function agentActivity(sessionId) {
  return state.activity.get(sessionId) || { runId: null, phase: 'idle' };
}

export function publishAgentEvent(sessionId, event) {
  for (const listener of state.listeners.get(sessionId) || []) {
    try { listener(event); } catch { /* A disconnected viewer cannot interrupt a run. */ }
  }
}

export function subscribeAgentEvents(sessionId, listener) {
  if (!state.listeners.has(sessionId)) state.listeners.set(sessionId, new Set());
  state.listeners.get(sessionId).add(listener);
  return () => {
    const listeners = state.listeners.get(sessionId);
    listeners?.delete(listener);
    if (!listeners?.size) state.listeners.delete(sessionId);
  };
}

export function setAgentActivity(sessionId, runId, phase) {
  const previous = agentActivity(sessionId);
  if (phase === 'idle' && previous.runId !== runId) return;
  if (previous.runId === runId && previous.phase === phase) return;
  const activity = { runId: phase === 'idle' ? null : runId, phase };
  if (phase === 'idle') state.activity.delete(sessionId);
  else state.activity.set(sessionId, activity);
  publishAgentEvent(sessionId, { type: 'activity', activity });
}

export function publicAgentMessage(message) {
  if (message.role !== 'tool' || JSON.stringify(message.result || {}).length <= 12000) return message;
  return { ...message, result: { completeStored: true, preview: JSON.stringify(message.result).slice(0, 4000) } };
}
