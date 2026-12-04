"use client";
import { useRef, useState } from "react";
import { maxAnnotationReplyLength } from "../lib/comments";
import { formatIdentityTime } from "../lib/identity-time";
import type { AnnotationReply } from "../lib/types";
import { AnnotationAttribution, IdentityAvatars, ProviderName, type Participant } from "./identity";
import { submitOnEnter } from "./submit-on-enter";

export function AnnotationReplies({ replies, participants, workspaceId, unread, onRead }: {
  replies?: AnnotationReply[];
  participants: Participant[];
  workspaceId: string;
  unread?: ReadonlySet<string>;
  onRead?: (reply: AnnotationReply) => void;
}) {
  if (!replies?.length) return null;
  return (
    <ol className="annotation-replies" role="list" aria-label="追评">
      {replies.map(reply => {
        const isUnread = unread?.has(reply.id) && Boolean(onRead);
        return (
          <li key={reply.id} data-reply-id={reply.id} tabIndex={-1} data-unread={isUnread || undefined} onClick={isUnread ? event => {
            // Keep focus on the reply when its read-action button disappears.
            if (event.currentTarget.contains(document.activeElement)) event.currentTarget.focus({ preventScroll: true });
            onRead?.(reply);
          } : undefined}>
            <div className="annotation-reply-meta">
              <AnnotationAttribution action="Replied" identity={reply.author} at={reply.createdAt} participants={participants}>
                <IdentityAvatars identity={reply.author} participants={participants} workspaceId={workspaceId} showTitle={false} />
              </AnnotationAttribution>
              {isUnread && <button type="button" className="annotation-reply-unread" title="未读追评，点击标为已读" aria-label="将此追评标为已读">
                <span className="annotation-unread-dot" aria-hidden="true" />
              </button>}
              {reply.author.origin === "ai" && <span className="comment-result-author"><ProviderName provider={reply.author.provider} /></span>}
              <time dateTime={reply.createdAt} title={new Date(reply.createdAt).toLocaleString()}>
                {formatIdentityTime(reply.createdAt)}
              </time>
            </div>
            <p>{reply.body}</p>
          </li>
        );
      })}
    </ol>
  );
}

export function AnnotationReplyForm({ id, canReply, disabled, onReply, onCancel, onSent }: {
  id: string;
  canReply: boolean;
  disabled: boolean;
  onReply?: (body: string, actionId: string) => Promise<unknown>;
  onCancel: () => void;
  onSent: (replyId: string, hadFocus: boolean) => void;
}) {
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const attempt = useRef<{ body: string; id: string } | null>(null);

  async function submit() {
    const text = body.trim();
    if (!onReply || !canReply || disabled || saving || !text) return;
    if (attempt.current?.body !== text) attempt.current = { body: text, id: crypto.randomUUID() };
    const replyId = attempt.current.id;
    setSaving(true);
    setError("");
    try {
      await onReply(text, replyId);
      onSent(replyId, Boolean(form.current?.contains(document.activeElement)));
    } catch (cause) {
      setError(cause instanceof TypeError ? "无法连接服务器，请重试。" : (cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form ref={form} id={id} className="comment-resolution-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label htmlFor={id + "-body"}><strong>添加追评</strong></label>
      <textarea id={id + "-body"} autoFocus required maxLength={maxAnnotationReplyLength}
        placeholder="写下对这条批注及已有追评的回应…"
        value={body} readOnly={saving}
        onChange={event => { setBody(event.target.value); setError(""); }}
        onKeyDown={submitOnEnter}
      />
      {!canReply && <p className="comment-resolution-error" role="status">当前批注无法追评。</p>}
      {error && <p className="comment-resolution-error" role="alert">{error}</p>}
      <div className="comment-resolution-actions">
        <button type="button" className="btn quiet" disabled={saving} onClick={onCancel}>取消</button>
        <button type="submit" className="btn" disabled={!canReply || disabled || saving || !body.trim()}>
          {saving ? "正在发送…" : "发送追评"}
        </button>
      </div>
    </form>
  );
}
