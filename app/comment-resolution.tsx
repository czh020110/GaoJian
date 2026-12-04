"use client";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, LoaderCircle } from "lucide-react";
import { commentOrigin, isOpenAnnotation } from "../lib/comments";
import type { Comment } from "../lib/types";
import { annotationHandler } from "../lib/annotation-identity";
import { formatIdentityTime } from "../lib/identity-time";
import { AnnotationAttribution, IdentityAvatars, identityUser, ProviderName, type Participant } from "./identity";
import { AnnotationReplyForm } from "./annotation-replies";
import { submitOnEnter } from "./submit-on-enter";

type ResultExpansion = { resultExpanded: boolean; onResultExpandedChange: (expanded: boolean) => void };
type ResolutionPeople = { participants: Participant[]; workspaceId: string; mayChangeHandlerModel?: boolean; onHandlerModelChange?: (provider: string) => void };

export function ResolutionResult({ comment, resultExpanded, onResultExpandedChange, participants, workspaceId, mayChangeHandlerModel, onHandlerModelChange }: { comment: Comment } & ResultExpansion & ResolutionPeople) {
  const contentId = useId();
  const hasResult = Boolean(comment.resolution?.trim());
  const handler = annotationHandler(comment);
  const user = handler && identityUser(handler, participants);
  if (!hasResult && !handler) return null;
  const toggleLabel = hasResult ? (resultExpanded ? "收起处理结果" : "展开处理结果") : "已处理";
  const toggle = <button type="button" className="comment-result-toggle" aria-expanded={hasResult ? resultExpanded : undefined}
    aria-controls={hasResult ? contentId : undefined} disabled={!hasResult}
    aria-label={toggleLabel} title={!handler && hasResult ? toggleLabel : undefined}
    onClick={event => { event.stopPropagation(); onResultExpandedChange(!resultExpanded); }}>
    {handler && <IdentityAvatars identity={handler} participants={participants} workspaceId={workspaceId} showTitle={false}/>}
    <strong>{handler ? "已处理" : "处理草稿"}</strong>{hasResult && <ChevronDown size={13} strokeWidth={1.8} />}
  </button>;
  return (
    <div className="comment-resolution-result" data-expanded={hasResult && resultExpanded}>
      <div className="comment-resolution-heading">
        {handler ? <AnnotationAttribution action="Completed" identity={handler} at={comment.resolvedAt!}
          participants={participants} focusable={!hasResult}>{toggle}</AnnotationAttribution> : toggle}
        {handler ? <span className="comment-result-meta">
          <span className="comment-result-author">{handler.origin === "ai" && <><ProviderName provider={handler.provider} mayChange={mayChangeHandlerModel} onChange={onHandlerModelChange} label="处理者 AI 供应商"/><i>·</i></>}{user?.username}</span>
          <time dateTime={comment.resolvedAt} title={comment.resolvedAt ? new Date(comment.resolvedAt).toLocaleString() : undefined}>{formatIdentityTime(comment.resolvedAt!)}</time>
        </span> : <span>待确认</span>}
      </div>
      {hasResult && <div id={contentId} className="comment-result-content" aria-hidden={!resultExpanded} inert={!resultExpanded}>
        <div><p>{comment.resolution}</p></div>
      </div>}
    </div>
  );
}

export default function CommentResolution({ comment, disabled, onChange, onComplete, onReply, replyDisabled = false, children, resultExpanded, onResultExpandedChange, participants, workspaceId, mayChangeHandlerModel, onHandlerModelChange }: {
  comment: Comment;
  disabled: boolean;
  onChange: (value: string) => void;
  onComplete: (value: string) => Promise<unknown>;
  onReply?: (body: string, actionId: string) => Promise<unknown>;
  replyDisabled?: boolean;
  children: ReactNode;
} & ResultExpansion & ResolutionPeople) {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [replying, setReplying] = useState(false);
  const replyFormId = useId();
  const replyButton = useRef<HTMLButtonElement>(null);
  const focusAfterSend = useRef<string | null>(null);
  const canReply = Boolean(onReply) && isOpenAnnotation(comment);
  const required = commentOrigin(comment) === "human";
  const value = comment.resolution || "";
  useLayoutEffect(() => {
    const replyId = focusAfterSend.current;
    if (!replyId || replying) return;
    if (document.activeElement !== document.body) {
      focusAfterSend.current = null;
      return;
    }
    const reply = replyButton.current?.closest("[data-comment-card]")
      ?.querySelector<HTMLElement>('li[data-reply-id="' + CSS.escape(replyId) + '"]');
    if (reply) {
      focusAfterSend.current = null;
      reply.focus({ preventScroll: true });
    }
  }, [replying, comment.replies]);
  const finish = async () => {
    if (saving || disabled || (required && !value.trim())) return;
    setSaving(true);
    setError("");
    try {
      await onComplete(value);
      setExpanded(false);
      onResultExpandedChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      {replying && <AnnotationReplyForm id={replyFormId} canReply={canReply} disabled={replyDisabled}
        onReply={onReply} onCancel={() => { setReplying(false); replyButton.current?.focus(); }}
        onSent={(replyId, hadFocus) => {
          focusAfterSend.current = hadFocus ? replyId : null;
          setReplying(false);
        }}/>}
      {expanded && !comment.resolvedAt ? (
        <form className="comment-resolution-form" onSubmit={(event) => { event.preventDefault(); void finish(); }}>
          <label htmlFor={"resolution-" + comment.id}>
            <strong>处理结果</strong><span>{required ? "必填" : "可选"}</span>
          </label>
          <textarea
            id={"resolution-" + comment.id}
            autoFocus
            required={required}
            maxLength={10000}
            value={value}
            disabled={saving || disabled}
            placeholder="说明修改内容，或直接答复此批注…"
            onChange={(event) => { setError(""); onChange(event.target.value); }}
            onKeyDown={submitOnEnter}
          />
          {error && <p className="comment-resolution-error" role="alert">{error}</p>}
          <div className="comment-resolution-actions">
            <button type="button" className="btn quiet" disabled={saving} onClick={() => setExpanded(false)}>收起</button>
            <button type="submit" className="btn" disabled={saving || disabled || (required && !value.trim())}>
              {saving ? <LoaderCircle size={13} strokeWidth={1.8} className="spin" /> : <Check size={13} strokeWidth={1.8} />}
              标记已处理
            </button>
          </div>
        </form>
      ) : (
        <ResolutionResult comment={comment} resultExpanded={resultExpanded} onResultExpandedChange={onResultExpandedChange} participants={participants} workspaceId={workspaceId} mayChangeHandlerModel={mayChangeHandlerModel} onHandlerModelChange={onHandlerModelChange}/>
      )}
      <div className={canReply ? "comment-footer with-reply" : "comment-footer"}>
        {children}
        {canReply && <button type="button" ref={replyButton} disabled={replyDisabled}
          aria-expanded={replying} aria-controls={replying ? replyFormId : undefined}
          onClick={() => {
            if (replying) document.getElementById(replyFormId + "-body")?.focus();
            else setReplying(true);
          }}>
          追评
        </button>}
        {!comment.resolvedAt && !expanded && (
          <button className="comment-resolution-toggle" disabled={disabled} aria-expanded={false} onClick={() => setExpanded(true)}>
            <Check size={13} strokeWidth={1.8} />标为已处理
          </button>
        )}
      </div>
    </>
  );
}
