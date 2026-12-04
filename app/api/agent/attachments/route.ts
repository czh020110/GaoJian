import { attachmentInfo, draftAttachments, getAttachment, readAttachment, removeDraftAttachment, saveAttachment, MAX_FILE_BYTES } from '../../../../server/agent-attachments.mjs';
import { workspaceFromRequest } from '../../../../lib/workspaces';
import { getWorkspace, AppError } from '../../../../lib/repository';
import { json, errorResponse, checkOrigin } from '../../../../lib/http';
import { sessionFromRequest } from '../../../../server/auth.mjs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const userId = sessionFromRequest(req)?.userId || '1';
    const workspaceId = workspaceFromRequest(req);
    getWorkspace(workspaceId);
    const query = new URL(req.url).searchParams;
    if (query.has('sessionId')) return json({ attachments: draftAttachments(query.get('sessionId'), workspaceId, userId) });
    const row = getAttachment(query.get('id'), workspaceId, userId);
    const inline = query.has('preview') && row.kind === 'image';
    return new Response(readAttachment(row), { headers: {
      'Content-Type': row.mime, 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    }});
  } catch (error) { return errorResponse(error); }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const userId = sessionFromRequest(req)?.userId || '1';
    const workspaceId = workspaceFromRequest(req);
    getWorkspace(workspaceId);
    const limit = MAX_FILE_BYTES + 1024 * 1024;
    if (Number(req.headers.get('content-length') || 0) > limit) throw new AppError(413, '每个附件最多 20 MB');
    const reader = req.body?.getReader();
    if (!reader) throw new AppError(400, '请选择附件');
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); throw new AppError(413, '每个附件最多 20 MB'); }
      chunks.push(value);
    }
    const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers.get('content-type') || '' } }).formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new AppError(400, '请选择附件');
    const row = saveAttachment(String(form.get('sessionId') || ''), workspaceId, file.name, Buffer.from(await file.arrayBuffer()), userId);
    return json({ attachment: attachmentInfo(row) });
  } catch (error) { return errorResponse(error); }
}

export async function DELETE(req: Request) {
  try {
    checkOrigin(req);
    const userId = sessionFromRequest(req)?.userId || '1';
    const workspaceId = workspaceFromRequest(req);
    getWorkspace(workspaceId);
    const input = await req.json();
    removeDraftAttachment(input.id, workspaceId, userId);
    return json({ ok: true });
  } catch (error) { return errorResponse(error); }
}
