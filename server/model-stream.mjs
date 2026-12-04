// Parse complete SSE frames across UTF-8 and CRLF chunk boundaries.
export async function* jsonEvents(body) {
  if (!body) throw new Error('模型服务未返回响应内容');
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = '', ended = false;
  const decode = frame => frame.split(/\r\n|\r|\n/).filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, '')).join('\n');
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let match;
      while ((match = /\r\n\r\n|\n\n|\r\r/.exec(buffer))) {
        const data = decode(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
        if (data === '[DONE]') return;
        if (data) yield JSON.parse(data);
      }
      if (buffer.length > 8 * 1024 * 1024) throw new Error('模型响应事件过大');
      if (done) {
        ended = true;
        const data = decode(buffer);
        if (data && data !== '[DONE]') yield JSON.parse(data);
        break;
      }
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function responseText(value) {
  return (value.output || []).filter(item => item.type === 'message')
    .flatMap(item => item.content || []).map(part => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '').join('') || value.output_text || '';
}

export async function consumeResponses(response, onText, onPhase) {
  if (!(response.headers.get('content-type') || '').includes('text/event-stream')) {
    const value = await response.json();
    if (value.error || (value.status && value.status !== 'completed')) throw new Error(value.error?.message || '模型响应未完成');
    const text = responseText(value);
    if (text) { onPhase('responding'); onText(text); }
    return { output: value.output || [], text };
  }
  let text = '', final = null, phase = 'waiting';
  const activity = next => { phase = next; onPhase(next); };
  for await (const item of jsonEvents(response.body)) {
    // Only provider reasoning lifecycle/content events establish a thinking state.
    if (item.type === 'response.output_item.added' && item.item?.type === 'reasoning' && item.item.status !== 'completed') activity('thinking');
    if (item.type === 'response.output_item.done' && item.item?.type === 'reasoning' && phase === 'thinking') activity('waiting');
    if (/^response\.reasoning(_summary)?_text\.delta$/.test(item.type) && item.delta) activity('thinking');
    if (/^response\.reasoning(_summary)?_text\.done$/.test(item.type) && phase === 'thinking') activity('waiting');
    if (['response.output_text.delta', 'response.refusal.delta'].includes(item.type) && item.delta) {
      activity('responding'); text += item.delta; onText(text);
    }
    if ((item.type === 'response.output_item.added' && item.item?.type === 'function_call') || item.type === 'response.function_call_arguments.delta') activity('tool');
    if (item.type === 'response.completed') { final = item.response; break; }
    if (['response.failed', 'response.incomplete', 'error'].includes(item.type))
      throw new Error(item.response?.error?.message || item.error?.message || item.message || '模型返回未完成的响应');
  }
  if (!final || final.status !== 'completed') throw new Error('模型连接中断，未收到完成事件。已完成的工具修改仍已保存。');
  const complete = responseText(final);
  if (complete && complete !== text) { text = complete; onPhase('responding'); onText(text); }
  return { output: final.output || [], text };
}

export async function consumeChat(response, onText, onPhase) {
  if (!(response.headers.get('content-type') || '').includes('text/event-stream')) {
    const value = await response.json(), choice = value.choices?.[0];
    if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason)) throw new Error(value.error?.message || '模型回复未完成，请检查兼容接口');
    const message = choice.message;
    message.content ||= message.refusal || '';
    if (message.content) { onPhase('responding'); onText(message.content); }
    return message;
  }
  let text = '', finish = '', reasoning = '';
  const calls = new Map();
  for await (const value of jsonEvents(response.body)) {
    if (value.error) throw new Error(value.error.message || '模型流式响应失败');
    const choice = value.choices?.find(item => item.index === 0 || item.index === undefined);
    if (!choice) continue;
    const delta = choice.delta || {};
    const thought = delta.reasoning_content || delta.reasoning;
    if (typeof thought === 'string' && thought) { onPhase('thinking'); reasoning += thought; }
    const content = delta.content || delta.refusal;
    if (typeof content === 'string' && content) { onPhase('responding'); text += content; onText(text); }
    for (const part of delta.tool_calls || []) {
      onPhase('tool');
      const call = calls.get(part.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (part.id) call.id += part.id;
      if (part.function?.name) call.function.name += part.function.name;
      if (part.function?.arguments) call.function.arguments += part.function.arguments;
      calls.set(part.index, call);
    }
    if (choice.finish_reason) { finish = choice.finish_reason; break; }
  }
  if (!['stop', 'tool_calls'].includes(finish)) throw new Error('模型连接中断或回复未完成。已收到的文字和工具修改已保留。');
  const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  if (toolCalls.some(call => !call.id || !call.function.name)) throw new Error('模型返回了不完整的工具调用');
  // Some compatible providers require their reasoning field in the next tool turn.
  // It stays in the server-side context; only visible text is persisted or pushed.
  return { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}), ...(reasoning ? { reasoning_content: reasoning } : {}) };
}
