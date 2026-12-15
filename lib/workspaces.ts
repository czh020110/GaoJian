export const DEFAULT_WORKSPACE = "main";

export type Workspace = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
  paperTitle?: string;
  access?: WorkspaceAccess;
};
export type SharePermissions = {
  canComment: boolean;
  canEdit: boolean;
  canManageFiles: boolean;
  canViewEarlierAnnotations: boolean;
  canUseAgent: boolean;
  canViewAiContributions: boolean;
};
export type WorkspaceAccess = SharePermissions & {
  owner: boolean;
  ownerId: string;
  canRead: boolean;
  canViewMemory: boolean;
  joinedAt: string | null;
};
export type WorkspaceUser = { id: string; username: string; isSystemOwner: boolean };

export function workspaceVisibilityKey(access?: WorkspaceAccess) {
  if (!access) return undefined;
  return JSON.stringify([access.canViewEarlierAnnotations ? null : access.joinedAt ?? "", access.canViewAiContributions]);
}

export function workspaceFromRequest(req: Request) {
  return new URL(req.url).searchParams.get("workspace") || DEFAULT_WORKSPACE;
}

export function workspacePath(path: string, id: string) {
  return path + (path.includes("?") ? "&" : "?") + "workspace=" + encodeURIComponent(id);
}
