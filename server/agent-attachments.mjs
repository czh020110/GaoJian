import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import { getDatabase, dataDir } from './database.mjs';
import { session } from './agent-store.mjs';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_CONTEXT_BYTES = 40 * 1024 * 1024;
export const MAX_ATTACHMENTS = 8;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const folder = () => path.join(dataDir, 'agent-files');
const textExtensions = new Set(['.txt','.md','.tex','.bib','.csv','.tsv','.json','.yaml','.yml','.xml','.html','.css','.js','.ts','.py','.r','.c','.cpp','.h','.java','.log']);
const mimeTypes = {
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif',
  '.pdf':'application/pdf', '.doc':'application/msword',
  '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls':'application/vnd.ms-excel', '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt':'application/vnd.ms-powerpoint', '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.rtf':'application/rtf', '.odt':'application/vnd.oasis.opendocument.text', '.zip':'application/zip',
};

function plainText(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw fail('文本文件需使用 UTF-8 编码'); }
  if (text.includes('\0')) throw fail('此文件不是可读取的文本文件');
  if (text.length > 500000) throw fail('文本附件最多包含 50 万个字符，请拆分后上传');
  return text;
}

function archiveText(bytes) {
  let count = 0, size = 0;
  const files = unzipSync(bytes, { filter: item => {
    if (!textExtensions.has(path.extname(item.name).toLowerCase())) return false;
    if (++count > 100 || (size += item.originalSize) > 2 * 1024 * 1024)
      throw fail('ZIP 内的文本文件过多或过大，请缩小附件范围');
    return true;
  }});
  const text = Object.entries(files).map(([name, content]) => `文件 ${name}\n${plainText(content)}`).join('\n\n');
  if (!text) throw fail('ZIP 内未找到可读取的文本或 LaTeX 文件');
  if (text.length > 500000) throw fail('ZIP 内的文本超过 50 万字符，请拆分后上传');
  return text;
}

function classify(name, bytes) {
  const extension = path.extname(name).toLowerCase();
  if (textExtensions.has(extension)) { plainText(bytes); return { kind: 'text', mime: 'text/plain' }; }
  const mime = mimeTypes[extension];
  if (!mime) throw fail('支持图片、PDF、Word、表格、幻灯片、文本和 LaTeX ZIP 文件');
  if (extension === '.zip') { archiveText(bytes); return { kind: 'archive', mime }; }
  if (mime.startsWith('image/')) {
    const valid = mime === 'image/png' ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : mime === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : mime === 'image/webp' ? bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP'
      : /^GIF8[79]a$/.test(bytes.subarray(0,6).toString());
    if (!valid) throw fail('图片内容与文件格式不符');
    return { kind: 'image', mime };
  }
  if (extension === '.pdf' && !bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))
    throw fail('PDF 文件格式无效');
  return { kind: 'file', mime };
}

export function attachmentInfo(row) {
  return { id: row.id, name: row.name, mime: row.mime, size: row.size, kind: row.kind };
}

export function getAttachment(id, workspaceId, userId = '1') {
  if (typeof id !== 'string') throw fail('附件编号无效');
  const row = getDatabase().prepare('SELECT * FROM agent_attachments WHERE id=? AND workspace_id=?').get(id, workspaceId);
  if (!row) throw fail('附件不存在于此工作区', 404);
  session(row.session_id, workspaceId, false, userId);
  return row;
}

export function readAttachment(row) {
  return fs.readFileSync(path.join(folder(), row.id));
}

export function draftAttachments(sessionId, workspaceId, userId = '1') {
  session(sessionId, workspaceId, false, userId);
  return getDatabase().prepare('SELECT * FROM agent_attachments WHERE session_id=? AND message_id IS NULL ORDER BY created_at,id')
    .all(sessionId).map(attachmentInfo);
}

export function saveAttachment(sessionId, workspaceId, originalName, bytes, userId = '1') {
  session(sessionId, workspaceId, false, userId);
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw fail('每个附件需为 1 字节至 20 MB', 413);
  const drafts = draftAttachments(sessionId, workspaceId, userId);
  if (drafts.length >= MAX_ATTACHMENTS || drafts.reduce((n, item) => n + item.size, bytes.length) > MAX_CONTEXT_BYTES)
    throw fail('每条消息最多 8 个附件，合计不超过 40 MB', 413);
  const name = String(originalName || 'attachment').replace(/[\\/\x00-\x1f]/g, '_').slice(0,180);
  const { kind, mime } = classify(name, bytes);
  const row = { id: randomUUID(), name, mime, kind, size: bytes.length };
  fs.mkdirSync(folder(), { recursive: true, mode: 0o700 });
  const target = path.join(folder(), row.id);
  fs.writeFileSync(target, bytes, { mode: 0o600, flag: 'wx' });
  try {
    getDatabase().prepare('INSERT INTO agent_attachments(id,workspace_id,session_id,name,mime,size,kind,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(row.id, workspaceId, sessionId, name, mime, bytes.length, kind, new Date().toISOString());
  } catch (error) { fs.unlinkSync(target); throw error; }
  return row;
}

export function removeDraftAttachment(id, workspaceId, userId = '1') {
  const row = getAttachment(id, workspaceId, userId);
  const result = getDatabase().prepare('DELETE FROM agent_attachments WHERE id=? AND message_id IS NULL').run(id);
  if (!result.changes) throw fail('已发送的附件保留在会话中', 409);
  fs.rmSync(path.join(folder(), row.id), { force: true });
}

export function validateMessageAttachments(ids, sessionId, workspaceId, protocol, userId = '1') {
  if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length)
    throw fail('附件列表无效，每条消息最多 8 个附件');
  const rows = ids.map(id => getAttachment(id, workspaceId, userId));
  for (const row of rows) {
    if (row.session_id !== sessionId || row.message_id) throw fail('附件不属于当前消息草稿', 409);
    if (protocol === 'chat-completions' && row.kind === 'file' && row.mime !== 'application/pdf')
      throw fail('此文件需要 Responses 接口。Chat Completions 可发送图片、PDF、文本及 LaTeX ZIP');
  }
  const existing = getDatabase().prepare('SELECT COALESCE(SUM(size),0) AS size FROM agent_attachments WHERE session_id=? AND message_id IS NOT NULL').get(sessionId).size;
  if (rows.reduce((n, row) => n + row.size, existing) > MAX_CONTEXT_BYTES)
    throw fail('此会话的附件合计超过 40 MB，请新建会话后发送', 413);
  return rows;
}

export function claimAttachments(rows, messageId) {
  for (const row of rows) {
    const result = getDatabase().prepare('UPDATE agent_attachments SET message_id=? WHERE id=? AND message_id IS NULL').run(messageId, row.id);
    if (!result.changes) throw fail('附件已被另一条消息使用，请重新读取草稿', 409);
  }
}

export function modelMessageContent(message, protocol, workspaceId, sessionId, userId = '1') {
  const attachments = message.attachments || [];
  if (!attachments.length) return message.text;
  const chat = protocol === 'chat-completions';
  const parts = [{ type: chat ? 'text' : 'input_text', text: message.text || '请查看这些附件。' }];
  for (const item of attachments) {
    const row = getAttachment(item.id, workspaceId, userId);
    if (row.session_id !== sessionId || row.message_id !== message.id) throw fail('附件与会话消息不匹配', 409);
    const bytes = readAttachment(row);
    if (row.kind === 'text' || row.kind === 'archive') {
      const text = row.kind === 'archive' ? archiveText(bytes) : plainText(bytes);
      parts.push({ type: chat ? 'text' : 'input_text', text: `附件 ${row.name}（用户资料）\n${text}` });
    } else {
      const data = `data:${row.mime};base64,${bytes.toString('base64')}`;
      if (row.kind === 'image') parts.push(chat ? { type: 'image_url', image_url: { url: data, detail: 'auto' } }
        : { type: 'input_image', image_url: data, detail: 'auto' });
      else if (chat) {
        if (row.mime !== 'application/pdf') throw fail('此会话包含文档附件，请切换到 Responses 接口');
        parts.push({ type: 'file', file: { filename: row.name, file_data: data } });
      } else parts.push({ type: 'input_file', filename: row.name, file_data: data });
    }
  }
  return parts;
}
