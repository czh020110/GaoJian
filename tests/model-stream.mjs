import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consumeResponses, consumeChat } from '../server/model-stream.mjs';

function stream(events) {
  const bytes = new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''));
  return new Response(new ReadableStream({ start(controller) {
    for (let index = 0; index < bytes.length; index += 2) controller.enqueue(bytes.slice(index, index + 2));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('Responses reasoning lifecycle, UTF-8/CRLF splits and authoritative final text', async () => {
  const phases = [], texts = [];
  const result = await consumeResponses(stream([
    { type: 'response.created' },
    { type: 'response.output_item.added', item: { type: 'reasoning' } },
    { type: 'response.reasoning_summary_text.delta', delta: 'private reasoning' },
    { type: 'response.output_item.done', item: { type: 'reasoning' } },
    { type: 'response.output_text.delta', delta: '你好' },
    { type: 'response.output_text.delta', delta: '。' },
    { type: 'response.completed', response: { status: 'completed', output_text: '你好！', output: [] } },
  ]), text => texts.push(text), phase => phases.push(phase));
  assert.deepEqual(texts, ['你好', '你好。', '你好！']);
  assert.deepEqual(phases, ['thinking', 'thinking', 'waiting', 'responding', 'responding', 'responding']);
  assert.equal(result.text, '你好！');
});

test('Waiting and historical reasoning usage never imply active thinking', async () => {
  const phases = [];
  await consumeResponses(stream([
    { type: 'response.created' }, { type: 'response.in_progress' },
    { type: 'response.output_text.delta', delta: 'Ready' },
    { type: 'response.completed', response: { status: 'completed', usage: { output_tokens_details: { reasoning_tokens: 10 } } } },
  ]), () => {}, phase => phases.push(phase));
  assert.deepEqual(phases, ['responding']);
});

test('Incomplete Responses preserve partial output and report failure', async () => {
  const texts = [];
  await assert.rejects(consumeResponses(stream([{ type: 'response.output_text.delta', delta: 'partial' }]), text => texts.push(text), () => {}), /中断/);
  assert.deepEqual(texts, ['partial']);
});

test('Chat stream assembles fragmented calls and keeps reasoning out of visible text', async () => {
  const phases = [], texts = [];
  const delta = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
  const result = await consumeChat(stream([
    delta({ reasoning_content: 'private' }), delta({ content: '检查' }), delta({ content: '完成' }),
    delta({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_', arguments: '{"comments":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { name: 'manuscript', arguments: '"all"}' } }] }),
    delta({}, 'tool_calls'),
  ]), text => texts.push(text), phase => phases.push(phase));
  assert.deepEqual(texts, ['检查', '检查完成']);
  assert.equal(phases[0], 'thinking'); assert.equal(phases.at(-1), 'tool');
  assert.deepEqual(result.tool_calls, [{ id: 'call_1', type: 'function', function: { name: 'read_manuscript', arguments: '{"comments":"all"}' } }]);
});

test('Chat interruptions fail and JSON-only compatible services remain supported', async () => {
  await assert.rejects(consumeChat(stream([{ choices: [{ delta: { content: 'partial' } }] }]), () => {}, () => {}), /中断/);
  const phases = [], texts = [];
  await consumeChat(Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'complete' } }] }), text => texts.push(text), phase => phases.push(phase));
  assert.deepEqual(texts, ['complete']); assert.deepEqual(phases, ['responding']);
});
