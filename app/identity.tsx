"use client";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import type { AnnotationIdentity, Comment, ContributorRole, VersionContributor } from "../lib/types";
import { AI_PROVIDERS, isAiProvider } from "../lib/ai-provider";
import { annotationCreator } from "../lib/annotation-identity";

export type Participant = { id: string; username: string; avatarVersion?: string | null };
export function UserAvatar({ user, workspaceId, size = 26, showTitle = true }: {
  user?: Participant; workspaceId: string; size?: number; showTitle?: boolean;
}) {
  const name = user?.username || "Unknown";
  return <span className="identity-avatar" title={showTitle ? name : undefined} aria-label={name} style={{ width: size, height: size }}>
    {user?.avatarVersion ? <img src={"/api/avatar?workspace=" + encodeURIComponent(workspaceId) + "&id=" + encodeURIComponent(user.id) + "&v=" + encodeURIComponent(user.avatarVersion)} alt=""/> : <span>{name.slice(0,1).toUpperCase()}</span>}
  </span>;
}
export function AiAvatar({ provider, size = 25, showTitle = true }: {
  provider?: string; size?: number; showTitle?: boolean;
}) {
  return <span className="ai-avatar" title={showTitle ? (provider || "AI") : undefined} aria-label={provider || "AI"} style={{ width: size, height: size }}>
    {isAiProvider(provider) ? <img src={"/ai/" + provider.toLowerCase() + ".svg"} alt=""/> : "AI"}
  </span>;
}
export function identityUser(identity: AnnotationIdentity, participants: Participant[]): Participant {
  return participants.find(user => identity.userId ? user.id === identity.userId : user.username === identity.username)
    || { id: identity.userId || "", username: identity.username };
}
export function IdentityAvatars({ identity, participants, workspaceId, size = 22, showTitle = true }: {
  identity: AnnotationIdentity; participants: Participant[]; workspaceId: string; size?: number; showTitle?: boolean;
}) {
  const user = identityUser(identity, participants);
  return identity.origin === "ai"
    ? <span className="identity-stack"><AiAvatar provider={identity.provider} size={size} showTitle={showTitle}/><UserAvatar user={user} workspaceId={workspaceId} size={Math.round(size * .78)} showTitle={showTitle}/></span>
    : <UserAvatar user={user} workspaceId={workspaceId} size={size} showTitle={showTitle}/>;
}

export function AnnotationAttribution({ action, identity, at, participants, focusable = true, children }: {
  action: "Created" | "Completed" | "Replied";
  identity: AnnotationIdentity;
  at: string;
  participants: Participant[];
  focusable?: boolean;
  children: ReactNode;
}) {
  const { username } = identityUser(identity, participants);
  const name = identity.origin === "ai" ? (identity.provider || "AI") + " · " + username : username;
  return <span className="annotation-attribution" role="group" aria-label={action + " by " + name}
    tabIndex={focusable ? 0 : undefined} data-comment-attribution={JSON.stringify([{ action, identity, at }])}>
    {children}
  </span>;
}
export function ProviderName({ provider, mayChange, onChange, label = "AI 模型名称" }: {
  provider?: string; mayChange?: boolean; onChange?: (provider: string) => void; label?: string;
}) {
  return mayChange && onChange ? <span className="provider-select-wrap">
    <select className="provider-select identity-name" aria-label={label} title={"修改" + label} value={provider || ""}
      onChange={event => { event.stopPropagation(); onChange(event.target.value); }} onClick={event => event.stopPropagation()}>
      {!provider && <option value="" disabled>AI</option>}{AI_PROVIDERS.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
    <ChevronDown size={11} strokeWidth={1.85} className="provider-select-chevron" aria-hidden="true" />
  </span> : <strong className="identity-name">{provider || "AI"}</strong>;
}
export function CommentIdentity({ comment, participants, workspaceId, mayChange, onChange }: {
  comment: Comment; participants: Participant[]; workspaceId: string; mayChange?: boolean; onChange?: (provider: string) => void;
}) {
  const identity = annotationCreator(comment);
  return <>
    <AnnotationAttribution action="Created" identity={identity} at={comment.createdAt} participants={participants}>
      <IdentityAvatars identity={identity} participants={participants} workspaceId={workspaceId}
        size={identity.origin === "ai" ? 25 : 26} showTitle={false}/>
    </AnnotationAttribution>
    {identity.origin === "ai"
      ? <ProviderName provider={identity.provider} mayChange={mayChange} onChange={onChange}/>
      : <strong className="identity-name">{identityUser(identity, participants).username}</strong>}
  </>;
}

const roleLabels: Record<ContributorRole, string> = {
  comment: "提出批注",
  resolve: "处理批注",
  edit: "修改正文",
};

function contributorDetails(contributor: VersionContributor, participants: Participant[]) {
  const matched = participants.find(user => contributor.userId ? user.id === contributor.userId : user.username === contributor.username);
  const name = matched?.username || contributor.username;
  const roles = contributor.roles.map(role => roleLabels[role]).join(" · ");
  if (contributor.origin === "ai") {
    const model = contributor.provider || "AI";
    const owner = matched?.username || (contributor.username && contributor.username !== model ? contributor.username : "");
    return { matched, primaryName: model, owner, roles };
  }
  return { matched, primaryName: name, owner: "", roles };
}

function contributorLabel(contributor: VersionContributor, participants: Participant[]) {
  const details = contributorDetails(contributor, participants);
  const head = details.owner ? `${details.primaryName} (${details.owner})` : details.primaryName;
  return `${head}${details.roles ? ` · ${details.roles}` : ""}`;
}

/** Stacked version contributor avatars: human authors first, followed by AI models. */
export function VersionAuthorStack({ contributors, participants, workspaceId, size = 20 }: {
  contributors: VersionContributor[];
  participants: Participant[];
  workspaceId: string;
  size?: number;
}) {
  const ordered = [
    ...contributors.filter(item => item.origin === "human"),
    ...contributors.filter(item => item.origin === "ai"),
  ];
  const [hovered, setHovered] = useState<{ index: number; contributor: VersionContributor; centerX: number; top: number; bottom: number } | null>(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hovered) return;
    const close = () => setHovered(null);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [hovered]);

  useLayoutEffect(() => {
    if (!hovered || !tipRef.current) return;
    const rect = tipRef.current.getBoundingClientRect();
    const above = hovered.top - rect.height - 8;
    setPosition({
      left: Math.max(8, Math.min(hovered.centerX - rect.width / 2, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(above >= 8 ? above : hovered.bottom + 8, window.innerHeight - rect.height - 8)),
    });
  }, [hovered]);

  if (!ordered.length) return null;

  function openTip(index: number, contributor: VersionContributor, element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    setHovered({ index, contributor, centerX: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom });
  }

  const hoveredDetails = hovered ? contributorDetails(hovered.contributor, participants) : null;

  return <>
    <span className="version-author-stack" aria-label={ordered.map(c => contributorLabel(c, participants)).join("，")}>
      {ordered.map((contributor, index) => {
        const details = contributorDetails(contributor, participants);
        const label = contributorLabel(contributor, participants);
        const user = details.matched || { id: contributor.userId || "", username: contributor.username };
        return <span
          key={(contributor.origin === "ai" ? "ai:" + (contributor.provider || contributor.username) : "human:" + (contributor.userId || contributor.username)) + ":" + index}
          className="version-author-avatar"
          tabIndex={0}
          aria-label={label}
          data-contributor-name={details.primaryName}
          data-contributor-label={label}
          onMouseEnter={event => openTip(index, contributor, event.currentTarget)}
          onMouseLeave={() => setHovered(cur => (cur?.index === index ? null : cur))}
          onFocus={event => openTip(index, contributor, event.currentTarget)}
          onBlur={() => setHovered(cur => (cur?.index === index ? null : cur))}
        >
          {contributor.origin === "ai"
            ? <AiAvatar provider={contributor.provider} size={size} showTitle={false} />
            : <UserAvatar user={user} workspaceId={workspaceId} size={size} showTitle={false} />}
        </span>;
      })}
    </span>
    {hovered && hoveredDetails && typeof document !== "undefined" && createPortal(
      <div ref={tipRef} className="version-author-tooltip" role="tooltip" style={position}>
        {hovered.contributor.origin === "ai"
          ? <AiAvatar provider={hovered.contributor.provider} size={18} showTitle={false} />
          : <UserAvatar user={hoveredDetails.matched || { id: hovered.contributor.userId || "", username: hovered.contributor.username }} workspaceId={workspaceId} size={18} showTitle={false} />}
        <div className="version-author-tooltip-text">
          <strong>
            {hoveredDetails.primaryName}
            {hoveredDetails.owner && <span className="attribution-owner"> · {hoveredDetails.owner}</span>}
          </strong>
          {hoveredDetails.roles && <small>{hoveredDetails.roles}</small>}
        </div>
      </div>,
      document.body,
    )}
  </>;
}
