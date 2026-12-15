import type { Manuscript } from "./manuscript";
export type Lang = "en" | "zh";
export type Block = {
  id: string;
  start: number;
  end: number;
  type: string;
  chapter: string;
  en: string;
  zh: string;
  number?: number;
  label?: string;
  images?: string[];
  referenceOwner?: string;
};
export type Content = {
  en: string;
  zh: string;
  sync: "aligned" | "zh-pending" | "en-updated";
  alignment?: { en: string; zh: string };
  updatedAt?: string;
  actor?: string;
  changeTracking?: Partial<Record<Lang, ChangeTracking>>;
};
export type ChangeAuthor = { userId: string; username: string; at: string; provider?: string; operationId?: string };
export type ChangeRun = { id: string; from: number; length: number; by?: ChangeAuthor };
export type ChangeTracking = { runs: ChangeRun[]; deleted: ChangeRun[] };
export type ContributorRole = "comment" | "resolve" | "edit";
export type VersionContributor = {
  origin: "human" | "ai";
  userId?: string;
  username: string;
  provider?: string;
  roles: ContributorRole[];
};
export type VersionSummary = {
  resolvedHuman: number;
  resolvedAi: number;
  openHuman: number;
  openAi: number;
  changesHuman: number;
  changesAi: number;
  changedBlocks: number;
  changesAvailable: boolean;
  contributors: VersionContributor[];
};
export type ActorIdentity = { userId: string; username: string; origin: "human" | "ai"; provider?: string; allowedWorkspaceIds?: string[] };
export type AnnotationIdentity = { userId?: string; username: string; origin: "human" | "ai"; provider?: string; originalProvider?: string; providerCorrectedAt?: string };
export type AnnotationModelTarget = "creator" | "completion";
export type AnnotationReply = {
  id: string;
  body: string;
  createdAt: string;
  author: AnnotationIdentity;
};
export type Comment = {
  id: string;
  blockId: string;
  lang: Lang;
  quote: string;
  prefix?: string;
  suffix?: string;
  start?: number;
  end?: number;
  anchorSource?: string;
  body: string;
  createdAt: string;
  actor: string;
  origin?: "human" | "ai";
  authorUserId?: string;
  modelProvider?: string;
  originalModelProvider?: string;
  modelCorrectedAt?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByIdentity?: AnnotationIdentity;
  resolution?: string;
  archivedIn?: string;
  deletedAt?: string;
  deletedBy?: string;
  updatedAt?: string;
  replies?: AnnotationReply[];
};
export type DocState = {
  workspaceId?: string;
  manuscriptId?: string;
  schemaVersion?: number;
  blocks: Record<string, Content>;
  baseline: Record<string, Content>;
  comments: Comment[];
  humanAttributionOnly?: true;
  checkpoint: { id: string; label: string; createdAt: string };
  recentOps: string[];
  sourceManuscript?: Manuscript;
  structureId?: string;
  sourceBaseline?: { tex: string; bib: string };
  sourceDrafts?: Record<string, SourceDraft>;
  sourceConflicts?: SourceConflict[];
  removedBlocks?: Record<string, { block: Block; content: Content; baseline: Content; deletionTracking?: Partial<Record<Lang, ChangeTracking>> }>;
  projectFiles?: Record<string, ProjectFileEntry | null>;
  projectTrash?: Record<string, { file: ProjectFileEntry; deletedAt: string; actor: string }>;
  filesVersion?: string;
  reviewBase?: {
    mode: "captured" | "reconstructed" | "original" | "unavailable";
    manuscriptId?: string;
    checkpoint?: { id: string; label: string; createdAt: string };
  };
};
export type ProjectFileEntry = { blob: string; size: number; updatedAt: string };
export type ProjectFileInfo = { path: string; size: number; mime: string; preview: "text" | "image" | "pdf" | "binary"; main: boolean; deleted?: boolean };
export type SourceScope = "full" | "chapter" | "bib";
export type SourceDraft = { scope: SourceScope; chapter?: string; base: string; value: string; updatedAt: string; changeTracking?: { base: ChangeTracking; current: ChangeTracking } };
export type SourceRange = { start: number; end: number };
// Offsets refer to the current English LaTeX. A widened range needs manual review.
export type SourceConflict = SourceRange & { id: string; base: string; incoming: string; manual?: boolean };
export type Envelope = { revision: number; state: DocState; updatedAt: string; seed?: Manuscript & { formatVersion: number }; visibilityKey?: string };
export type AnnotationReplyReceipt = { revision: number; updatedAt: string; commentId: string; reply: AnnotationReply };
export type AnnotationVisibilityReceipt = Pick<Envelope, "revision" | "updatedAt"> & {
  comment: Pick<Comment, "id" | "updatedAt" | "deletedAt" | "deletedBy">;
};
export type ParagraphRestoreReceipt = {
  revision: number;
  updatedAt: string;
  blockId: string;
  content: Content;
  baseline: Content;
  structureId?: string;
  sourceConflicts?: SourceConflict[];
};
export type TextPatch = {
  block_id: string;
  language: Lang;
  old_text: string;
  new_text: string;
};
export type TextEdit = { blockId: string; lang: Lang; base: string; value: string };
export type Action = {
  workspaceId?: string;
  id: string;
  manuscriptId?: string;
  kind:
    | "edit"
    | "edit_batch"
    | "patch"
    | "comment"
    | "resolve"
    | "annotation"
    | "annotation_reply"
    | "annotation_delete"
    | "annotation_restore"
    | "annotation_model"
    | "checkpoint"
    | "restore"
    | "revert"
    | "source_draft"
    | "source_discard"
    | "source_apply"
    | "source_patch"
    | "source_merge"
    | "source_merge_resolve"
    | "file"
    | "align";
  blockId?: string;
  lang?: Lang;
  base?: string;
  value?: string;
  edits?: TextEdit[];
  comment?: Comment;
  commentId?: string;
  label?: string;
  versionId?: string;
  baselineId?: string;
  baseContent?: { en: string; zh: string };
  resolution?: string;
  baseResolution?: string;
  baseResolvedAt?: string;
  body?: string;
  annotationStatus?: "open" | "completed";
  modelProvider?: string;
  patches?: TextPatch[];
  modelTarget?: AnnotationModelTarget;
  expectedRevision?: number;
  sourceScope?: SourceScope;
  chapter?: string;
  draftBase?: string;
  sourcePatches?: { old_text: string; new_text: string }[];
  sourceConflictId?: string;
  sourceResolution?: "current" | "incoming" | "manual";
  fileOperation?: "put" | "rename" | "delete" | "restore";
  filePath?: string;
  newPath?: string;
  fileEntry?: ProjectFileEntry;
  replace?: boolean;
};
