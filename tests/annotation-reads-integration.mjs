// Run against a disposable local instance. This test creates accounts and writes annotations.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { GAOJIAN_TEST_URL, INITIAL_USERNAME, INITIAL_PASSWORD } = process.env;
assert(GAOJIAN_TEST_URL && INITIAL_USERNAME && INITIAL_PASSWORD, 'Supply the isolated test URL and initial login in the environment');
const base = new URL(GAOJIAN_TEST_URL);
assert(['127.0.0.1', 'localhost'].includes(base.hostname), 'Only run this test on a local instance');

function client() {
  let cookie;
  return async (path, body, expected = 200) => {
    const response = await fetch(new URL(path, base), {
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };
}

const owner = client(), reader = client(), other = client();
const credentials = () => ({ username: 'reads_' + randomUUID().slice(0, 12), password: randomUUID() });
await owner('/api/auth/login', { username: INITIAL_USERNAME, password: INITIAL_PASSWORD });
const readerCredentials = credentials();
await reader('/api/auth/register', readerCredentials, 201);
await other('/api/auth/register', credentials(), 201);
const pending = await owner('/api/shares?workspace=main', { canComment: false }, 201);
const initial = await owner('/api/state?init=1');
const manuscriptId = initial.state.manuscriptId;
const scope = '/api/annotation-reads?workspace=main&manuscript=' + encodeURIComponent(manuscriptId);
await client()(scope, undefined, 401);
await reader(scope, undefined, 403);
await reader('/api/shares/accept', { token: pending.token });
const before = await reader(scope);
assert(Number.isFinite(Date.parse(before.since)));
assert.deepEqual(before.read, []);

const commentId = randomUUID(), replyId = randomUUID(), nextReplyId = randomUUID();
const blockId = initial.seed.blocks.find(block => block.type === 'paragraph').id;
const action = (kind, fields, id = randomUUID()) => owner('/api/action', { kind, id, ...fields });
const created = await action('comment', { comment: { id: commentId, blockId, lang: 'en', body: 'Unread integration fixture', quote: '' } });
const first = await action('annotation_reply', { commentId, expectedRevision: created.revision, body: 'First follow-up' }, replyId);
const second = await action('annotation_reply', { commentId, expectedRevision: first.revision, body: 'Second follow-up' }, nextReplyId);
const getRead = async request => new Set((await request(scope)).read);
const receipt = (reply = '') => JSON.stringify([commentId, reply]);

await reader(scope, { commentId, replyId: randomUUID() }, 404);
await reader(scope + '-wrong', { commentId }, 404);
await reader(scope, { commentId, replyId: '' }, 400);
await other(scope, { commentId }, 403);
await owner(scope, { commentId, replyId });
assert.deepEqual(await getRead(owner), new Set(), 'The human author has no receipts for their own content');

await reader(scope, { commentId, replyId });
await reader(scope, { commentId, replyId });
assert.deepEqual((await reader(scope)).read, [receipt(replyId)], 'A reply receipt neither duplicates nor marks the parent or sibling');
await reader(scope, { commentId });
const newSession = client();
await newSession('/api/auth/login', readerCredentials);
assert.deepEqual(await getRead(newSession), new Set([receipt(), receipt(replyId)]));
assert.deepEqual(await getRead(owner), new Set());
assert.equal((await owner('/api/state')).revision, second.revision);
assert.equal((await reader(scope + '-wrong')).read.length, 0);

const deleted = await action('annotation_delete', { commentId, expectedRevision: second.revision });
await reader(scope, { commentId, replyId: nextReplyId }, 404);
await action('annotation_restore', { commentId, expectedRevision: deleted.revision });
assert.deepEqual(await getRead(reader), new Set([receipt(), receipt(replyId)]));
console.log('Verified independent read receipts, read-only member access, scope and account isolation, idempotency, and no manuscript revision change.');
