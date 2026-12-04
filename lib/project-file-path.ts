export class ProjectFileError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const maxProjectFileSize = 40 * 1024 * 1024;
export const maxProjectFiles = 600;
export const maxProjectSize = 160 * 1024 * 1024;

export function projectPathConflict(paths: Iterable<string>) {
  const names = new Set(paths);
  for (const name of names) {
    for (let at = name.indexOf("/"); at > 0; at = name.indexOf("/", at + 1)) {
      if (names.has(name.slice(0, at))) return true;
    }
  }
  return false;
}

export function projectPath(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 512 || /[\\\x00-\x1f\x7f]/.test(value)
    || value.split("/").some(part => !part || [".", "..", ".git", "__proto__", "constructor", "prototype"].includes(part) || part.startsWith(".gaojian-")))
    throw new ProjectFileError(400, "请使用有效的工程相对路径，不能包含 ..、反斜杠或系统目录");
  return value;
}
