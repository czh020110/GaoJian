export const DEFAULT_WORKSPACE = "main";

export type Workspace = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
  paperTitle?: string;
  access?: WorkspaceAccess;
};
export type WorkspaceAccess = { owner: boolean; ownerId: string; canRead: boolean; canComment: boolean; canEdit: boolean; canManageFiles: boolean };
export type WorkspaceUser = { id: string; username: string; isSystemOwner: boolean };

export function workspaceFromRequest(req: Request) {
  return new URL(req.url).searchParams.get("workspace") || DEFAULT_WORKSPACE;
}

export function workspacePath(path: string, id: string) {
  return path + (path.includes("?") ? "&" : "?") + "workspace=" + encodeURIComponent(id);
}
