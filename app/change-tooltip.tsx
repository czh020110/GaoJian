"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AnnotationIdentity, ChangeAuthor } from "../lib/types";
import { uniqueChangeAuthors } from "../lib/change-authors.mjs";
import { attributionTime } from "../lib/identity-time";
import { IdentityAvatars, identityUser, type Participant } from "./identity";

type Attribution = { action: string; identity: AnnotationIdentity; at: string; updatedAt?: string };
type Tip = { rows: Attribution[]; left: number; top: number; bottom: number };

export function AttributionRows({ rows, participants, workspaceId }: { rows: Attribution[]; participants: Participant[]; workspaceId: string }) {
  return <>{rows.length ? rows.map((row, index) => {
    const user = identityUser(row.identity, participants);
    const ai = row.identity.origin === "ai";
    const time = attributionTime(row.at, row.action === "Edited" ? row.updatedAt : undefined);
    return <div key={index} className="attribution-row" data-attribution-action={row.action}>
      <IdentityAvatars identity={row.identity} participants={participants} workspaceId={workspaceId} showTitle={false}/>
      <span>{row.action} by <strong>{ai ? row.identity.provider || "AI" : user.username}</strong>
        {ai && <span className="attribution-owner"> · {user.username}</span>}
        <time className="attribution-time" data-time-source={time.source} dateTime={time.dateTime}
          title={time.dateTime ? new Date(time.dateTime).toLocaleString() : undefined}> · {time.text}</time>
      </span>
    </div>;
  }) : <div><span>Edit author unavailable</span></div>}</>;
}

export default function ChangeTooltip({ workspaceId, participants }: { workspaceId: string; participants: Participant[] }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const [position, setPosition] = useState({ left: 12, top: 12 });
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      // An annotation's own attribution takes priority inside tracked insertions.
      const annotation = target?.closest<HTMLElement>("[data-comment-attribution]");
      const node = annotation || target?.closest<HTMLElement>("[data-edit-authors]");
      if (!node) { setTip(null); return; }
      try {
        const rows: Attribution[] = annotation
          ? JSON.parse(annotation.dataset.commentAttribution || "[]")
          : uniqueChangeAuthors(JSON.parse(node.dataset.editAuthors || "[]")).map((author: ChangeAuthor) => ({
            action: "Edited", at: author.at, updatedAt: node.dataset.editUpdatedAt,
            identity: { userId: author.userId, username: author.username, origin: author.provider ? "ai" : "human", provider: author.provider },
          }));
        if (!Array.isArray(rows) || rows.some(row => !row.identity || typeof row.identity.username !== "string")) { setTip(null); return; }
        const rect = node.getBoundingClientRect();
        setTip({ rows, left: rect.left, top: rect.top, bottom: rect.bottom });
      } catch { setTip(null); }
    };
    const hide = () => setTip(null);
    const leave = (event: PointerEvent) => { if (!event.relatedTarget) hide(); };
    const dismiss = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    document.addEventListener("pointerover", show);
    document.addEventListener("focusin", show);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerout", leave);
    document.addEventListener("keydown", dismiss);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerover", show);
      document.removeEventListener("focusin", show);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, []);
  useLayoutEffect(() => {
    if (!tip || !element.current) return;
    const rect = element.current.getBoundingClientRect();
    const above = tip.top - rect.height - 10;
    setPosition({
      left: Math.max(12, Math.min(tip.left, innerWidth - rect.width - 12)),
      top: Math.max(10, Math.min(above >= 10 ? above : tip.bottom + 10, innerHeight - rect.height - 10)),
    });
  }, [tip]);
  if (!tip) return null;
  return createPortal(<div ref={element} className="change-tooltip" role="tooltip" style={position}>
    <AttributionRows rows={tip.rows} participants={participants} workspaceId={workspaceId}/>
  </div>, document.body);
}
