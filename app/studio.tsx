"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  Code2,
  LockKeyhole,
  CloudCheck,
  CloudUpload,
  WifiOff,
  GitCompareArrows,
  GitMerge,
  MessageSquare,
  FilePenLine,
  History,
  BookmarkPlus,
  ChevronRight,
  ChevronDown,
  Search,
  X,
  ArrowUpRight,
  Check,
  CheckCheck,
  Download,
  BookOpen,
  ArrowLeft,
  Plus,
  FileText,
  RotateCcw,
  LoaderCircle,
  TriangleAlert,
  Languages,
  Expand,
  ArrowRight,
  PanelRightClose,
  PanelRightOpen,
  FileUp,
  Trash2,
  ZoomIn,
  PenLine,
} from "lucide-react";
import { useDocument } from "./use-document";
import Modal from "./modal";
import Editor from "./editor";
import Account from "./account";
import AppearanceSettings from "./appearance";
import WorkspaceMemory from "./workspace-memory";
import { annotationReplyIndicator, commentOrigin, commentSourceLabel } from "../lib/comments";
import { annotationSelection, annotationTargets } from "../lib/annotation-dom";
import { annotationHandler, withAnnotationModel } from "../lib/annotation-identity";
import { followAnnotationPopover, type AnnotationDraftAnchor } from "../lib/annotation-popover";
import { contentSync, hasContentChanges } from "../lib/content-state";
import { blockDisplayNumbers, formatBlockNumber } from "../lib/block-numbering";
import AgentPanel from "./agent-panel";
import WorkspacePicker from "./workspace-picker";
import CopyButton from "./copy-button";
import SourceDialog from "./source-dialog";
import { locateSourceConflicts, SourceConflictDialog, SourceMergeDialog } from "./source-merge";
import "./source-merge.css";
import ProjectFiles from "./project-files";
import BlockHistory from "./paragraph-history";
import VersionReview from "./version-review";
import VersionComparisonPicker from "./version-comparison-picker";
import ShareWorkspace from "./share-workspace";
import ChangeTooltip from "./change-tooltip";
import SectionNavigation, { SectionStatusDots, SectionStatusLegend } from "./section-navigation";
import { sectionOutline, navigationStatuses } from "../lib/section-navigation";
import { CommentIdentity, VersionAuthorStack, type Participant } from "./identity";
import { blockHistoryLabels, comparisonRows, comparisonChapters, changedComparisonRows, comparisonChangeCount, isCurrentReadingRow, type SavedComparison, type VersionChoice } from "../lib/version-comparison";
import CommentResolution, { ResolutionResult } from "./comment-resolution";
import { AnnotationReplies } from "./annotation-replies";
import { useAnnotationReads } from "./use-annotation-reads";
import { isLiveAnnotation } from "../lib/annotation-reads";
import "./annotation-reads.css";
import { submitOnEnter } from "./submit-on-enter";
import { DEFAULT_WORKSPACE, workspacePath, workspaceVisibilityKey, type Workspace, type WorkspaceUser, type WorkspaceAccess } from "../lib/workspaces";
import { baselineCitations, currentCitations, manuscriptSource, metadata, chapterSource, currentChapters, currentReferences, documentLabels, maskComments, isReadingBlock } from "../lib/manuscript";
import { baselineRenderContext, renderBlock, inline, searchRegex, searchableText } from "../lib/latex";
import { highlightSearchMatches, locateSearchText } from "../lib/search-dom";
import { searchReplacement, type SearchMatch } from "../lib/search";
import type { AnnotationModelTarget, AnnotationReply, Block, Comment, Lang, TextEdit } from "../lib/types";

const commentFilters = [
  { id: "all", label: "全部", empty: "暂无批注" },
  { id: "unread", label: "未读", empty: "没有未读批注" },
  { id: "resolved", label: "已处理", empty: "没有已处理的批注" },
  { id: "open", label: "未处理", empty: "没有未处理的批注" },
] as const;
type CommentFilter = (typeof commentFilters)[number]["id"];

const panelTabs = [
  { id: "comments", label: "批注和讨论", Icon: MessageSquare },
  { id: "search", label: "搜索", Icon: Search },
  { id: "versions", label: "版本历史", Icon: History },
] as const;
type PanelTab = (typeof panelTabs)[number]["id"];

type SearchBatch = { id: string; manuscriptId?: string; edits: TextEdit[]; total: number };
type ReplacementPreview = SearchBatch & { replacement: string; count: Record<Lang, number>; examples: SearchMatch[] };
type ParagraphRestore = {
  actionId: string;
  manuscriptId?: string;
  blockId: string;
  display?: number;
  baselineId: string;
  label: string;
  baseContent: Record<Lang, string>;
};
const narrowPanel = "(max-width: 900px)";
const narrowSidebar = "(max-width: 700px)";

const formatDate = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
const initialPrefs = {
  chapter: "abstract",
  diff: true,
  comments: true,
  comparisonId: "LAST",
  sidebar: true,
  sidebarTab: "contents" as "contents" | "files",
  sourceWrapLines: false,
};
export default function Studio({ workspace, workspaces, user, onWorkspaceChange, onWorkspacesUpdate }: {
  workspace: Workspace;
  workspaces: Workspace[];
  user: WorkspaceUser;
  onWorkspaceChange: (id: string) => void;
  onWorkspacesUpdate: (workspaces: Workspace[]) => void;
}) {
  const preferencesKey = user.id === "1" ? (workspace.id === DEFAULT_WORKSPACE ? "pi-maf-preferences" : "gaojian-preferences-" + workspace.id) : "gaojian-preferences-" + user.id + "-" + workspace.id;
  const api = (path: string) => workspacePath(path, workspace.id);
  const initialView = workspaceVisibilityKey(workspace.access);
  const doc = useDocument(workspace.id, user.id, user.username, initialView),
    { data, seed, status, error, conflict } = doc;
  const state = data?.state;
  const [people, setPeople] = useState<Participant[]>([]);
  const [access, setAccess] = useState<WorkspaceAccess>(workspace.access || {
    owner:false,ownerId:"",canRead:false,canComment:false,canEdit:false,canManageFiles:false,
    canViewEarlierAnnotations:false,canUseAgent:false,canViewAiContributions:false,canViewMemory:false,joinedAt:null,
  });
  const visibilityKey = data?.visibilityKey ?? initialView;
  async function loadPeople() {
    const response = await fetch(api("/api/participants"), {cache:"no-store"});
    if (response.status === 403) { location.assign("/"); return; }
    if (!response.ok) return;
    const result = await response.json(); setPeople(result.participants); setAccess(result.access);
  }
  useEffect(() => { void loadPeople(); const timer = setInterval(() => void loadPeople(), 12000); return () => clearInterval(timer); }, [workspace.id, user.id]);
  const [prefs, setPrefs] = useState(initialPrefs),
    [ready, setReady] = useState(false),
    [searchQuery, setSearchQuery] = useState(""),
    [scope, setScope] = useState("all"),
    [panel, setPanel] = useState<PanelTab | null>(null),
    [mobileSidebarOpen, setMobileSidebarOpen] = useState(false),
    [toolbarOpen, setToolbarOpen] = useState(false),
    [caseSensitive, setCaseSensitive] = useState(false),
    [wholeWord, setWholeWord] = useState(false),
    [replaceValue, setReplaceValue] = useState(""),
    [showReplace, setShowReplace] = useState(false),
    [replacePreview, setReplacePreview] = useState<ReplacementPreview | null>(null),
    [replaceUndo, setReplaceUndo] = useState<SearchBatch | null>(null),
    [batchBusy, setBatchBusy] = useState(false),
    [replaceNotice, setReplaceNotice] = useState(""),
    [replaceError, setReplaceError] = useState(""),
    [selectedComment, setSelectedComment] = useState(""),
    [commentFilter, setCommentFilter] = useState<CommentFilter>("all"),
    [showDeleted, setShowDeleted] = useState(false),
    [changingComment, setChangingComment] = useState<{ id: string; manuscriptId?: string; restore: boolean } | null>(null),
    [selection, setSelection] = useState<AnnotationDraftAnchor | null>(null),
    [composer, setComposer] = useState(false),
    [commentText, setCommentText] = useState(""),
    [source, setSource] = useState<{
      id: string;
      lang: Lang;
      chapter?: string;
    } | null>(null),
    [sourceMode, setSourceMode] = useState<"block" | "full" | "chapter">(
      "full",
    ),
    [snapshot, setSnapshot] = useState(false),
    [label, setLabel] = useState(""),
    [versions, setVersions] = useState<VersionChoice[]>([]),
    [comparison, setComparison] = useState<SavedComparison | null>(null),
    [comparing, setComparing] = useState(false),
    [previewVersion, setPreviewVersion] = useState<any>(null),
    [timelineOpen, setTimelineOpen] = useState(true),
    [restoring, setRestoring] = useState<any>(null),
    [renamingVersion, setRenamingVersion] = useState<VersionChoice | null>(null),
    [renameLabel, setRenameLabel] = useState(""),
    [atom, setAtom] = useState<any>(null),
    [image, setImage] = useState(""),
    [reference, setReference] = useState<any>(null),
    [toast, setToast] = useState(""),
    [working, setWorking] = useState(false),
    [zoom, setZoom] = useState(100);
  const [importFile, setImportFile] = useState<File | null>(null),
    [importMain, setImportMain] = useState(""),
    [importCandidates, setImportCandidates] = useState<string[]>([]),
    [importError, setImportError] = useState(""),
    [editingComment, setEditingComment] = useState<{
      id: string;
      body: string;
    } | null>(null);
  const [revertingBlock, setRevertingBlock] = useState("");
  const [editingBlockId, setEditingBlockId] = useState<string>();
  const [paragraphRestore, setParagraphRestore] = useState<ParagraphRestore | null>(null);
  const [paragraphRestoreError, setParagraphRestoreError] = useState("");
  const [blockHistory, setBlockHistory] = useState<{ url: string; displayNumber: string; label: string } | null>(null);
  const [annotationFocus, setAnnotationFocus] = useState<Comment | null>(null);
  const [expandedResolutions, setExpandedResolutions] = useState<Set<string>>(() => new Set());
  const [removedBlockId, setRemovedBlockId] = useState("");
  const [mergeDialog, setMergeDialog] = useState<string | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null),
    commentInput = useRef<HTMLTextAreaElement>(null);
  const annotationPopover = useRef<HTMLElement | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const versionCacheRef = useRef(new Map<string, { state: any; summaryKey: string }>());
  const searchLocateCleanup = useRef<(() => void) | null>(null);
  const sidebarTrigger = useRef<HTMLButtonElement>(null);
  const sidebarClose = useRef<HTMLButtonElement>(null);
  const toolbarTrigger = useRef<HTMLButtonElement>(null);
  const panelTrigger = useRef<HTMLButtonElement>(null);
  const panelTabList = useRef<HTMLDivElement>(null);
  const lastPanel = useRef<PanelTab>("comments");
  const panelOpen = Boolean(panel && (panel !== "comments" || prefs.comments));
  const panelSearch = useRef<HTMLInputElement>(null);
  const undoReplacement = useRef<HTMLButtonElement>(null);
  const searchResults = useRef<HTMLDivElement>(null);
  const searchScrollTop = useRef(0);
  const closeVersionPreview = () => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setPreviewVersion(null);
  };
  useLayoutEffect(() => {
    if (!selection || !annotationPopover.current || !scroller.current) return;
    return followAnnotationPopover(annotationPopover.current, scroller.current, selection, composer);
  }, [selection, composer, prefs.comments]);
  useEffect(() => {
    try {
      setPrefs({
        ...initialPrefs,
        ...JSON.parse(localStorage.getItem(preferencesKey) || "{}"),
      });
    } catch {}
    setReady(true);
  }, []);
  useEffect(() => {
    if (ready)
      localStorage.setItem(preferencesKey, JSON.stringify(prefs));
  }, [prefs, ready]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const layout = window.matchMedia(narrowSidebar);
    const resetDrawer = () => setMobileSidebarOpen(false);
    layout.addEventListener("change", resetDrawer);
    return () => layout.removeEventListener("change", resetDrawer);
  }, []);
  function closeSidebar() {
    if (window.matchMedia(narrowSidebar).matches) setMobileSidebarOpen(false);
    else setPrefs(previous => ({ ...previous, sidebar: false }));
    requestAnimationFrame(() => sidebarTrigger.current?.focus({ preventScroll: true }));
  }
  function toggleSidebar() {
    setToolbarOpen(false);
    if (mobileSidebarOpen) {
      closeSidebar();
      return;
    }
    if (window.matchMedia(narrowSidebar).matches) setMobileSidebarOpen(true);
    else setPrefs(previous => ({ ...previous, sidebar: true }));
    requestAnimationFrame(() => sidebarClose.current?.focus({ preventScroll: true }));
  }
  function closeToolbar() {
    setToolbarOpen(false);
    toolbarTrigger.current?.focus({ preventScroll: true });
  }
  function closePanel() {
    setPanel(null);
    requestAnimationFrame(() => panelTrigger.current?.focus({ preventScroll: true }));
  }
  function returnToDocument() {
    setPanel(null);
    requestAnimationFrame(() => scroller.current?.focus({ preventScroll: true }));
  }
  function selectChapter(id: string) {
    setPrefs(previous => ({ ...previous, chapter: id }));
    setScope("all");
    if (id !== "references") scroller.current?.scrollTo({ top: 0 });
    if (mobileSidebarOpen) {
      setMobileSidebarOpen(false);
      returnToDocument();
    }
  }
  function focusSelectedPanelTab() {
    panelTabList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }
  function openPanel() {
    setToolbarOpen(false);
    setMobileSidebarOpen(false);
    setPanel(lastPanel.current === "comments" && !prefs.comments ? "search" : lastPanel.current);
    requestAnimationFrame(focusSelectedPanelTab);
  }
  function navigatePanelTabs(event: React.KeyboardEvent<HTMLButtonElement>, current: PanelTab) {
    const { key } = event;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
    const available = panelTabs.filter(tab => tab.id !== "comments" || prefs.comments);
    const index = available.findIndex(tab => tab.id === current);
    const direction = key === "ArrowLeft" ? -1 : 1;
    const nextIndex = key === "Home" ? 0 : key === "End" ? available.length - 1
      : (index + direction + available.length) % available.length;
    const next = available[nextIndex].id;
    event.preventDefault();
    setPanel(next);
    panelTabList.current?.querySelector<HTMLButtonElement>(`#right-panel-tab-${next}`)?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (panel) lastPanel.current = panel;
  }, [panel]);
  useLayoutEffect(() => {
    if (panelOpen && window.matchMedia(narrowPanel).matches) focusSelectedPanelTab();
  }, [panelOpen]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (e.target instanceof Element && e.target.closest("dialog[open]")) return;
        if (toolbarOpen && toolbarTrigger.current?.getClientRects().length) {
          closeToolbar();
          return;
        }
        if (mobileSidebarOpen && !source && !image && !composer) {
          closeSidebar();
          return;
        }
        if (panel && !composer && !source && !image) closePanel();
        setComposer(false);
        setSelection(null);
        setSource(null);
        setAtom(null);
        setImage("");
        setReference(null);
        setSnapshot(false);
        closeVersionPreview();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        doc.flush();
        setToast("正在同步当前工作状态");
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [doc.flush, panel, composer, source, image, mobileSidebarOpen, toolbarOpen]);
  useEffect(() => {
    if (composer) commentInput.current?.focus();
  }, [composer]);
  useEffect(() => {
    let timer: any;
    const handler = () => {
      clearTimeout(timer);
      timer = setTimeout(() => capture(), 30);
    };
    document.addEventListener("selectionchange", handler);
    document.addEventListener("mouseup", handler);
    document.addEventListener("keyup", handler);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", handler);
      document.removeEventListener("mouseup", handler);
      document.removeEventListener("keyup", handler);
    };
  }, [composer, state, prefs.comments]);
  useEffect(() => {
    if (!state) return;
    const controller = new AbortController();
    fetch(api("/api/versions?summary=1"), { signal: controller.signal })
        .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
        .then((v) => {
          if (!controller.signal.aborted && Array.isArray(v)) setVersions(v);
        })
        .catch(() => { if (!controller.signal.aborted) setToast("版本列表加载失败"); });
    return () => controller.abort();
  }, [panel, state?.checkpoint.id, state?.manuscriptId, workspace.id, visibilityKey]);
  useLayoutEffect(() => {
    closeVersionPreview();
    versionCacheRef.current.clear();
    setVersions([]);
    setAnnotationFocus(null);
    setBlockHistory(null);
  }, [visibilityKey]);
  useEffect(() => () => previewAbortRef.current?.abort(), []);
  useEffect(() => {
    if (!ready) return;
    if (prefs.comparisonId === "LAST") { setComparison(null); setComparing(false); return; }
    const controller = new AbortController();
    // Keep the selected version and its diff count in lockstep. Until the new
    // snapshot arrives, the previous version must not remain the active base.
    setComparison(null);
    setComparing(true);
    fetch(api("/api/versions?comparison=1&id=" + encodeURIComponent(prefs.comparisonId)), {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    }).then(async response => {
      const value = await response.json();
      if (!response.ok || value.version?.id !== prefs.comparisonId || !Array.isArray(value.paper?.blocks) || !value.blocks)
        throw new Error();
      if (!controller.signal.aborted) setComparison(value);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setComparison(null);
      setPrefs(previous => ({ ...previous, comparisonId: "LAST" }));
      setToast("对照版本读取失败，已切换到 LAST");
    }).finally(() => { if (!controller.signal.aborted) setComparing(false); });
    return () => controller.abort();
  }, [ready, prefs.comparisonId, workspace.id, visibilityKey]);
  useEffect(() => {
    if (prefs.comments) return;
    setPanel(previous => previous === "comments" ? null : previous);
    setAnnotationFocus(null);
  }, [prefs.comments]);
  const blocks: Block[] = seed?.blocks || [];
  const sourceConflicts = useMemo(() => seed && state ? locateSourceConflicts(seed, state) : null, [seed, state]);
  const conflictIndex = sourceConflicts?.conflicts.findIndex(item => item.id === mergeDialog) ?? -1;
  const activeSourceConflict = sourceConflicts?.conflicts[conflictIndex];
  const displayNumbers = useMemo(() => seed ? blockDisplayNumbers(seed, state) : new Map<string, number>(), [seed, state]);
  const activeComparison = comparison && comparison.version.id === prefs.comparisonId ? comparison : null;
  const comparisonReady = prefs.comparisonId === "LAST" || Boolean(activeComparison);
  const showDiff = prefs.diff && comparisonReady;
  const rows = useMemo(() => seed && state ? comparisonRows(seed, state, activeComparison, editingBlockId) : [], [seed, state, activeComparison, editingBlockId]);
  const displayedRows = useMemo(() => showDiff ? rows : rows.filter(row =>
    (!row.removed && row.block.id === editingBlockId) || isCurrentReadingRow(row)), [rows, showDiff, editingBlockId]);
  const changedRows = useMemo(() => comparisonReady ? changedComparisonRows(rows) : [], [rows, comparisonReady]);
  const changeCount = useMemo(() => comparisonChangeCount(changedRows), [changedRows]);
  const chapterChangeCount = useMemo(() => comparisonChangeCount(changedRows.filter(row => row.block.chapter === prefs.chapter)), [changedRows, prefs.chapter]);
  const chapters = useMemo(() => seed && state
    ? comparisonChapters(seed, state, displayedRows, activeComparison) : [],
    [seed, state, displayedRows, activeComparison]);
  const chapterKey = JSON.stringify(chapters);
  const labels = documentLabels(seed?.original || "");
  const hasReferences = Boolean(seed?.bib?.trim() || /\\(?:bibliography|printbibliography|begin\{thebibliography\})/.test(maskComments(seed?.original || "")));
  const documentMetadata = useMemo(
    () => metadata(currentSource()),
    [seed, state?.blocks],
  );
  useEffect(() => {
    document.title = (documentMetadata.title || workspace.name) + " · 稿间";
  }, [documentMetadata.title, workspace.name]);
  useEffect(() => {
    if (
      chapters.length &&
      !chapters.some((item: string[]) => item[0] === prefs.chapter) &&
      !(prefs.chapter === "references" && hasReferences)
    )
      setPrefs((previous) => ({ ...previous, chapter: chapters[0][0] }));
  }, [chapterKey, hasReferences, prefs.chapter]);
  const pendingVisibility = changingComment?.manuscriptId === state?.manuscriptId ? changingComment : null;
  const pendingDeletion = pendingVisibility?.restore === false ? pendingVisibility.id : undefined;
  const comments = useMemo(() => pendingDeletion ? state?.comments.filter(c => c.id !== pendingDeletion) : state?.comments, [state?.comments, pendingDeletion]);
  const annotationReads = useAnnotationReads(workspace.id, user.id, state ? state.manuscriptId || "initial" : undefined, comments, setToast);
  const unreadAnnotations = prefs.comments ? annotationReads.count : 0;
  const activeCommentFilter = useRef<HTMLButtonElement>(null);
  const activeComments = comments?.filter(isLiveAnnotation) || [],
    deletedComments = state?.comments.filter((c) => !c.archivedIn && c.deletedAt) || [],
    visibleComments = showDeleted ? deletedComments : activeComments.filter(c =>
      commentFilter === "all" ||
      (commentFilter === "unread" && annotationReads.threads.has(c.id)) ||
      (commentFilter === "resolved" && Boolean(c.resolvedAt)) ||
      (commentFilter === "open" && !c.resolvedAt)),
    // Keep the hidden card mounted until confirmation so a failed deletion preserves its editor state.
    pendingCard = !showDeleted && pendingDeletion ? state?.comments.find(c => c.id === pendingDeletion && isLiveAnnotation(c)) : undefined,
    commentEmptyTitle = showDeleted ? "没有已删除的批注" : commentFilters.find(filter => filter.id === commentFilter)?.empty,
    canManageComment = (comment: Comment) => access.canComment && (access.owner || (comment.authorUserId || "1") === user.id),
    canChangeHandlerModel = (comment: Comment) => {
      const handler = annotationHandler(comment);
      return handler?.origin === "ai" && access.canComment && (access.owner || handler.userId === user.id);
    },
    lastChanged = blocks.filter(
      (b) =>
        state &&
        isReadingBlock(b, state.blocks[b.id], state.baseline[b.id]) &&
        hasContentChanges(state.blocks[b.id], state.baseline[b.id]),
    ),
    changed = changedRows.map(row => row.block),
    pending = blocks.filter((b) => isReadingBlock(b, state?.blocks[b.id]) && state?.blocks[b.id].zh.trim() && state.blocks[b.id].sync === "zh-pending"),
    untranslated = blocks.filter((b) => isReadingBlock(b, state?.blocks[b.id]) && !["title", "author"].includes(b.type) && !state?.blocks[b.id].zh.trim());
  const changeHandlerModel = (comment: Comment, provider: string) => void doc.immediate({
    kind: "annotation_model", commentId: comment.id, modelTarget: "completion", modelProvider: provider, baseResolvedAt: comment.resolvedAt,
  }).catch(cause => setToast((cause as Error).message));
  const referenceIndex = useMemo(
    () => seed ? currentReferences(seed, state) : {},
    [seed, state?.blocks],
  );
  const citationIndex = useMemo(() => seed ? currentCitations(seed, state) : {}, [seed, state?.blocks]);
  const comparisonCitations = useMemo(() => activeComparison ? {
    cites: currentCitations(activeComparison.paper, { blocks: activeComparison.blocks }),
    bibliography: activeComparison.paper.bibliography,
  } : undefined, [activeComparison]);
  const previousCitations = useMemo(
    () => comparisonCitations ?? (seed && state ? baselineCitations(seed, state) : undefined),
    [comparisonCitations, seed, state?.baseline, state?.sourceBaseline, state?.removedBlocks],
  );
  const referenceKey = JSON.stringify([referenceIndex, citationIndex, previousCitations?.cites]);
  const ctx = useMemo(
    () => ({
      cites: citationIndex,
      refs: referenceIndex,
      bibliography: seed?.bibliography || {},
      baselineCitations: previousCitations,
      assetId: seed?.assetId,
      assetEndpoint: api("/api/files?figure=1&v=" + encodeURIComponent(state?.filesVersion || "initial")),
      assetFiles: Object.keys(state?.projectFiles || {}),
    }),
    [seed, referenceKey, comparisonCitations, state?.sourceBaseline?.bib, state?.filesVersion, workspace.id],
  );
  const versionContext = useMemo(
    () => {
      const paper = previewVersion?.state?._manuscript || seed;
      return paper && previewVersion?.state ? {
        cites: currentCitations(paper, previewVersion.state),
        refs: currentReferences(paper, previewVersion.state),
        bibliography: paper.bibliography,
        baselineCitations: baselineCitations(paper, previewVersion.state),
        assetId: paper.assetId,
        assetEndpoint: api("/api/files?figure=1&version=" + encodeURIComponent(previewVersion.id)),
        assetFiles: Object.keys(previewVersion.state.projectFiles || {}),
        humanAttributionOnly: previewVersion.state.humanAttributionOnly,
      } : ctx;
    },
    [previewVersion, seed, ctx],
  );
  const comparisonContext = useMemo(() => activeComparison && comparisonCitations ? {
    ...comparisonCitations,
    refs: currentReferences(activeComparison.paper, { blocks: activeComparison.blocks }),
    assetId: activeComparison.paper.assetId,
    assetEndpoint: api("/api/files?figure=1&version=" + encodeURIComponent(activeComparison.version.id)),
    assetFiles: activeComparison.assetFiles,
  } : ctx, [activeComparison, comparisonCitations, ctx, workspace.id]);
  const comparisonLabel = activeComparison?.version.label ||
    (prefs.comparisonId === "LAST"
      ? state?.checkpoint.label || "LAST"
      : versions.find(version => version.id === prefs.comparisonId)?.label || "加载中");
  const selectedVersion = activeComparison?.version ||
    (prefs.comparisonId === "LAST" ? null : versions.find(version => version.id === prefs.comparisonId) || null);
  const visible = displayedRows.filter(
    (row) =>
      !["title", "author"].includes(row.block.type) &&
      row.block.chapter === prefs.chapter &&
      (scope !== "changed" || (!row.removed && row.block.id === editingBlockId) || changed.some((c) => c.id === row.block.id)),
  );
  const chapter = chapters.find((c: string[]) => c[0] === prefs.chapter) ||
    chapters[0] || ["", ""];
  const { chapters: chapterStatuses, blocks: blockStatuses } = useMemo(() => seed && state && comments
    ? navigationStatuses(seed, { ...state, comments }, comparisonReady ? rows : []) : { chapters: {}, blocks: {} }, [seed, state, comments, rows, comparisonReady]);
  const outline = seed && prefs.chapter !== "references"
    ? sectionOutline(seed, rows, prefs.chapter, chapter[1], new Set(visible.map(row => row.block.id)), activeComparison?.paper)
    : [];
  const searchPattern = useMemo(() => {
    const term = searchQuery.trim();
    return term ? searchRegex(term, { caseSensitive, wholeWord }) : null;
  }, [searchQuery, caseSensitive, wholeWord]);
  const searchMatches = useMemo(() => {
    const matches: SearchMatch[] = [];
    if (!searchPattern) return matches;
    for (const row of rows) {
      if (row.removed || ["title", "author"].includes(row.block.type)) continue;
      for (const lang of ["en", "zh"] as const) {
        const { text, map } = searchableText(row.content[lang]);
        let occurrence = 0;
        for (const match of text.matchAll(searchPattern)) {
          const at = match.index, end = at + match[0].length;
          matches.push({
            blockId: row.block.id, lang, offsets: map.slice(at, end), occurrence: occurrence++,
            before: text.slice(Math.max(0, at - 36), at), found: match[0], after: text.slice(end, end + 36),
            display: displayNumbers.get(row.block.id),
          });
        }
      }
    }
    return matches;
  }, [rows, searchPattern, displayNumbers]);
  useEffect(() => {
    if (!searchPattern || !scroller.current) return;
    const stopHighlighting = highlightSearchMatches(scroller.current, searchPattern);
    return () => {
      stopHighlighting?.();
      searchLocateCleanup.current?.();
      searchLocateCleanup.current = null;
    };
  }, [searchPattern]);
  useLayoutEffect(() => {
    searchScrollTop.current = 0;
    if (searchResults.current) searchResults.current.scrollTop = 0;
  }, [searchPattern]);
  useLayoutEffect(() => {
    if (panel === "search" && searchResults.current) searchResults.current.scrollTop = searchScrollTop.current;
  }, [panel]);
  function locateMatch(match: SearchMatch) {
    const row = rows.find(item => item.block.id === match.blockId);
    if (!row || !searchPattern || !scroller.current) return;
    if (window.matchMedia(narrowPanel).matches) returnToDocument();
    setScope("all");
    if (row.block.chapter !== prefs.chapter) setPrefs(previous => ({ ...previous, chapter: row.block.chapter }));
    searchLocateCleanup.current?.();
    searchLocateCleanup.current = locateSearchText(scroller.current, match.blockId, match.lang, match.occurrence, searchPattern);
  }
  function prepareReplacement(matches: SearchMatch[]) {
    if (!state || !access.canEdit || batchBusy) return;
    const { edits, affected, count } = searchReplacement(state.blocks, matches, replaceValue);
    setReplaceError("");
    if (!edits.length) {
      setReplaceNotice("命中文字已与替换内容相同。");
      return;
    }
    setReplacePreview({
      id: crypto.randomUUID(), manuscriptId: state.manuscriptId, edits, total: affected.length,
      count, examples: affected.slice(0, 3), replacement: replaceValue,
    });
  }
  async function submitReplacement(batch: SearchBatch, undo = false) {
    if (batchBusy || !access.canEdit || !state) return;
    if (batch.manuscriptId !== state.manuscriptId) {
      setReplaceError("当前文稿已更换，请重新搜索。");
      return;
    }
    setBatchBusy(true);
    setReplaceError("");
    try {
      await doc.immediate({ kind: "edit_batch", manuscriptId: batch.manuscriptId, edits: batch.edits }, batch.id);
      if (undo) {
        setReplaceUndo(null);
        setReplaceNotice(`已恢复 ${batch.total} 处文字。`);
        requestAnimationFrame(() => panelSearch.current?.focus({ preventScroll: true }));
      } else {
        setReplacePreview(null);
        setReplaceUndo({
          id: crypto.randomUUID(), manuscriptId: batch.manuscriptId, total: batch.total,
          edits: batch.edits.map(edit => ({ ...edit, base: edit.value, value: edit.base })),
        });
        setReplaceNotice(`${replacePreview?.replacement ? "已替换" : "已删除"} ${batch.total} 处文字。`);
        requestAnimationFrame(() => undoReplacement.current?.focus({ preventScroll: true }));
      }
    } catch (cause) {
      setReplaceError(cause instanceof TypeError ? "无法连接服务器，请重试。" : (cause as Error).message);
    } finally {
      setBatchBusy(false);
    }
  }
  useEffect(() => {
    if (!annotationFocus || !prefs.comments) return;
    const comment = annotationFocus;
    const key = CSS.escape(comment.id);
    const root = document.querySelector<HTMLElement>(
      `[data-block="${CSS.escape(comment.blockId)}"][data-lang="${comment.lang}"]:is([data-editor-root],[data-comparison-root])`,
    );
    const card = document.querySelector<HTMLElement>(`[data-comment-card="${key}"]`);
    const highlighted = annotationTargets(root, comment);
    const target = highlighted[0];
    if (card) highlighted.push(card);
    const containers = [...new Set([scroller.current, card?.closest(".panel-scroll")].filter(Boolean))] as HTMLElement[];
    let quietTimer: ReturnType<typeof setTimeout>;
    let flashTimer: ReturnType<typeof setTimeout>;
    // Start the 500 ms flash after smooth scrolling settles, so it remains
    // visible even when the target is far down a different chapter.
    const flash = () => {
      for (const container of containers) container.removeEventListener("scroll", schedule);
      for (const element of highlighted) element.classList.add("annotation-locate-flash");
      flashTimer = setTimeout(() => {
        for (const element of highlighted) element.classList.remove("annotation-locate-flash");
        setAnnotationFocus(null);
      }, 500);
    };
    const schedule = () => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(flash, 100);
    };
    for (const container of containers) container.addEventListener("scroll", schedule, { passive: true });
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    schedule();
    return () => {
      clearTimeout(quietTimer);
      clearTimeout(flashTimer);
      for (const container of containers) container.removeEventListener("scroll", schedule);
      for (const element of highlighted) element.classList.remove("annotation-locate-flash");
    };
  }, [annotationFocus, prefs.chapter, scope, seed, activeComparison, showDiff, prefs.comments]);
  function showSource(mode: "full" | "chapter", chapterId?: string) {
    setSource({
      id:
        blocks.find((block) => block.chapter === chapterId)?.id ||
        blocks[0]?.id,
      lang: "en",
      chapter: chapterId,
    });
    setSourceMode(mode);
  }
  function go(id: string, comment?: Comment) {
    const b = displayedRows.find(row => row.block.id === id)?.block;
    if (!b) { if (state?.removedBlocks?.[id]) setRemovedBlockId(id); return; }
    setScope("all");
    setPrefs((p) => ({ ...p, chapter: b.chapter }));
    if (comment) { setAnnotationFocus({ ...comment }); return; }
    setTimeout(
      () =>
        document
          .getElementById("row-" + id)
          ?.scrollIntoView({ behavior: "smooth", block: "center" }),
      70,
    );
  }
  useEffect(() => {
    const f = (e: Event) => go((e as CustomEvent).detail);
    window.addEventListener("goto-block", f);
    return () => window.removeEventListener("goto-block", f);
  }, [displayedRows, state?.removedBlocks]);
  function expandResolution(id: string, expanded: boolean) {
    setExpandedResolutions(previous => {
      const next = new Set(previous);
      if (expanded) next.add(id); else next.delete(id);
      return next;
    });
  }
  function locateComment(comment: Comment, fromDocument = false) {
    if (!prefs.comments) return;
    if (fromDocument) expandResolution(comment.id, true);
    if (!fromDocument && window.matchMedia(narrowPanel).matches) returnToDocument();
    else setPanel("comments");
    setShowDeleted(Boolean(comment.deletedAt));
    const unread = annotationReads.threads.get(comment.id);
    if (isLiveAnnotation(comment) && fromDocument && (
      (commentFilter === "unread" && !unread?.replies.size) ||
      (commentFilter === "resolved" && !comment.resolvedAt) ||
      (commentFilter === "open" && comment.resolvedAt)
    )) {
      // The target must stay visible on the right, even when opening it reads its last unread item.
      setCommentFilter("all");
    } else if (!fromDocument && commentFilter === "unread" && unread?.original && !unread.replies.size) {
      focusFilterIfRemoving(comment.id);
    }
    void annotationReads.markRead(comment);
    setSelectedComment(comment.id);
    go(comment.blockId, comment);
  }
  function focusFilterIfRemoving(commentId: string) {
    const card = document.activeElement?.closest("[data-comment-card]");
    if (card?.getAttribute("data-comment-card") === commentId) activeCommentFilter.current?.focus({ preventScroll: true });
  }
  function readReply(comment: Comment, reply: AnnotationReply) {
    const unread = annotationReads.threads.get(comment.id);
    if (commentFilter === "unread" && unread && !unread.original && unread.replies.size === 1) focusFilterIfRemoving(comment.id);
    void annotationReads.markRead(comment, reply);
  }
  function change(b: Block, lang: Lang, value: string) {
    if (!access.canEdit) return;
    const base = state!.blocks[b.id][lang];
    if (base !== value)
      doc.enqueue({ kind: "edit", blockId: b.id, lang, base, value });
  }
  async function revertParagraph(restore: ParagraphRestore) {
    if (revertingBlock) return;
    const { actionId, manuscriptId, blockId, baselineId, baseContent } = restore;
    setRevertingBlock(blockId);
    setParagraphRestoreError("");
    try {
      await doc.immediate({ kind: "revert", manuscriptId, blockId, baselineId, baseContent }, actionId);
      setParagraphRestore(null);
      setToast("已恢复本段中英文");
      requestAnimationFrame(() => scroller.current?.focus({ preventScroll: true }));
    } catch (cause) {
      const error = cause as Error;
      setParagraphRestoreError(error.name === "TimeoutError" ? "等待服务器确认超时，请重试。"
        : error instanceof TypeError ? "无法连接服务器，请重试。" : error.message);
    } finally {
      setRevertingBlock("");
    }
  }
  async function changeCommentVisibility(comment: Comment, restore = false) {
    if (changingComment || !state) return;
    const { manuscriptId } = state;
    if (!restore) focusFilterIfRemoving(comment.id);
    setChangingComment({ id: comment.id, manuscriptId, restore });
    try {
      await doc.immediate({ kind: restore ? "annotation_restore" : "annotation_delete", commentId: comment.id, manuscriptId });
      setEditingComment(previous => previous?.id === comment.id ? null : previous);
      setSelectedComment(previous => previous === comment.id ? "" : previous);
      setToast(restore ? "批注已恢复" : "批注已删除，可在已删除列表恢复");
    } catch (cause) {
      const error = cause as Error;
      setToast(error.name === "TimeoutError" ? "等待服务器确认超时，请核对批注状态后重试。" : error.message);
    } finally { setChangingComment(null); }
  }
  function capture() {
    if (!access.canComment || composer || !prefs.comments) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      setSelection(null);
      return;
    }
    const r = sel.getRangeAt(0);
    const start = (
      r.startContainer.nodeType === 1
        ? r.startContainer
        : r.startContainer.parentElement
    ) as HTMLElement;
    const end = (
      r.endContainer.nodeType === 1
        ? r.endContainer
        : r.endContainer.parentElement
    ) as HTMLElement;
    const root = start.closest("[data-editor-root]") as HTMLElement;
    if (!root || !root.contains(end)) {
      setSelection(null);
      return;
    }
    const anchor = annotationSelection(root, r);
    if (!anchor.quote || anchor.quote.length > 20000) return;
    const blockId = root.dataset.block, lang = root.dataset.lang;
    if (!blockId || (lang !== "en" && lang !== "zh") || !state?.blocks[blockId]) return;
    setSelection({
      blockId,
      lang,
      ...anchor,
      anchorSource: state.blocks[blockId][lang],
    });
  }
  function addComment() {
    if (!commentText.trim() || !selection) return;
    const c: Comment = {
      ...selection,
      id: crypto.randomUUID(),
      body: commentText.trim(),
      createdAt: new Date().toISOString(),
      actor: user.username,
      authorUserId: user.id,
      origin: "human",
    };
    doc.enqueue({ kind: "comment", comment: c });
    setComposer(false);
    setSelection(null);
    setCommentText("");
    setPanel("comments");
    setShowDeleted(false);
    if (commentFilter === "unread" || commentFilter === "resolved") setCommentFilter("all");
    setSelectedComment(c.id);
    window.getSelection()?.removeAllRanges();
  }
  async function retain() {
    setWorking(true);
    try {
      await doc.immediate({
        kind: "checkpoint",
        label:
          label.trim() ||
          "修订版本 · " + new Date().toLocaleDateString("zh-CN"),
      });
      setSnapshot(false);
      setLabel("");
      setToast(activeComparison ? "版本已保留，所选对照版本保持不变" : "版本已保留，LAST 对照已更新");
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  async function restore() {
    setWorking(true);
    try {
      await doc.immediate({ kind: "restore", versionId: restoring.id });
      setRestoring(null);
      closeVersionPreview();
      setToast("已恢复。恢复前的工作状态已自动备份。");
      setPanel(null);
      setTimeout(() => setPanel("versions"), 20);
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  async function renameVersion() {
    if (!renamingVersion) return;
    const trimmed = renameLabel.trim();
    if (!trimmed) { setToast("版本名称不能为空"); return; }
    setWorking(true);
    try {
      const response = await fetch(api("/api/versions?id=" + encodeURIComponent(renamingVersion.id)), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: trimmed }),
      });
      const value: any = await response.json();
      if (!response.ok) throw new Error(value.error || "重命名失败");
      // Refresh list labels (and the selected comparison's label) in place.
      const refreshed: any = await fetch(api("/api/versions?summary=1")).then((r) => r.ok ? r.json() : null).catch(() => null);
      if (Array.isArray(refreshed)) setVersions(refreshed);
      setRenamingVersion(null);
      setToast("版本已重命名为「" + value.label + "」");
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  function openVersionPreview(v: VersionChoice) {
    previewAbortRef.current?.abort();
    const key = workspace.id + ":" + v.id;
    const summaryKey = JSON.stringify(v.summary || null);
    const cached = versionCacheRef.current.get(key);
    if (cached && cached.summaryKey === summaryKey) {
      setPreviewVersion({ ...v, state: cached.state, loading: false, error: "" });
      return;
    }
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewVersion({ ...v, state: null, loading: true, error: "" });
    fetch(api("/api/versions?review=1&id=" + encodeURIComponent(v.id)), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("版本读取失败");
        const payload = await response.json();
        if (controller.signal.aborted) return;
        versionCacheRef.current.set(key, { state: payload, summaryKey });
        if (versionCacheRef.current.size > 10) versionCacheRef.current.delete(versionCacheRef.current.keys().next().value!);
        setPreviewVersion((current: any) => current?.id === v.id ? { ...current, state: payload, loading: false, error: "" } : current);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setPreviewVersion((current: any) => current?.id === v.id ? { ...current, loading: false, error: "版本读取失败，请重试" } : current);
      });
  }
  function download(
    name: string,
    value: string | Uint8Array,
    type = "text/plain",
  ) {
    const blob = new Blob([value as any], { type });
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function currentSource() {
    return seed && state ? manuscriptSource(seed, state) : "";
  }
  async function exportZip() {
    setWorking(true);
    try {
      if (!(await doc.settle())) throw new Error("请先同步所有修改");
      const response = await fetch(api("/api/files?export=1"));
      if (!response.ok) throw new Error((await response.json()).error || "导出失败");
      download(documentMetadata.shortTitle.replace(/[^a-zA-Z0-9\u3400-\u9fff_-]/g, "_") + "-source.zip", new Uint8Array(await response.arrayBuffer()), "application/zip");
      setToast("已导出当前英文主稿、文献、图片与批注副本");
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  if (!data || !seed)
    return (
      <div className="loading-screen">
        <img src="/favicon.svg" width={70} height={70} alt="" />
        <h1>稿间</h1>
        <p>
          {status === "offline"
            ? "正在重新连接服务器文稿…"
            : "正在加载文稿…"}
        </p>
        <LoaderCircle className="spin" size={22} />
        {status === "offline" && (
          <button className="btn" onClick={() => location.reload()}>
            重新连接
          </button>
        )}
      </div>
    );
  const hasPaper = !!seed.original;
  const syncStatus = pendingVisibility && status === "saved" ? "saving" : status;
  const syncLabel = {
    loading: "正在读取状态…",
    saved: "所有更改已同步",
    saving: "正在同步…",
    conflict: "需要合并修改",
    offline: "离线 · 草稿已暂存",
  }[syncStatus];
  const sourcePreview = !source ? "" : sourceMode === "full"
    ? currentSource()
    : sourceMode === "chapter"
      ? chapterSource(seed, state!, source.chapter || prefs.chapter)
      : state!.blocks[source.id]?.[source.lang] || "";
  const sourceCaption = sourceMode === "chapter" && source?.chapter
    ? source.chapter === "references" ? "references.bib" : chapters.find((item: string[]) => item[0] === source.chapter)?.[1] || source.chapter
    : seed.filename;
  return (
    <div
      className={
        "studio " + (hasPaper ? "" : "empty ") +
        (!prefs.sidebar ? "sidebar-collapsed" : "") +
        (mobileSidebarOpen ? " mobile-sidebar-open" : "") +
        (panelOpen ? " has-panel" : "") + (!prefs.comments ? " annotations-hidden" : "")
      }
    >
      <header className="workspace-toolbar">
        <div className="brand">
          <button type="button" className="icon-btn sidebar-toggle" ref={sidebarTrigger}
            aria-label={mobileSidebarOpen ? "收起目录" : "展开目录"}
            title={mobileSidebarOpen ? "收起目录" : "展开目录"}
            aria-expanded={mobileSidebarOpen} aria-controls="studio-sidebar" onClick={toggleSidebar}>
            {mobileSidebarOpen ? <PanelLeftClose size={16} strokeWidth={1.75} /> : <PanelLeftOpen size={16} strokeWidth={1.75} />}
          </button>
          <span className="brand-name">稿间</span>
          <span className="brand-divider" />
          <WorkspacePicker workspace={workspace} workspaces={workspaces} disabled={working}
            beforeChange={async () => {
              (document.activeElement as HTMLElement | null)?.blur();
              return doc.settle();
            }}
            onChange={onWorkspaceChange} onUpdate={onWorkspacesUpdate} />
        </div>
        {hasPaper && <>
          <button type="button" className="icon-btn toolbar-toggle" ref={toolbarTrigger}
            title="文稿工具" aria-label="文稿工具" aria-controls="manuscript-tools" aria-expanded={toolbarOpen}
            onClick={() => {
              setMobileSidebarOpen(false);
              setToolbarOpen(open => !open);
            }}>
            <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <div className="manuscript-tools" id="manuscript-tools" data-open={toolbarOpen}>
            <div className="view-tabs">
              <button
                className={scope === "all" ? "active" : ""}
                aria-pressed={scope === "all"}
                onClick={() => setScope("all")}
              >
                <Languages size={15} strokeWidth={1.75} />
                中英对照
              </button>
              <button
                className={scope === "changed" ? "active" : ""}
                aria-pressed={scope === "changed"}
                title={comparisonReady ? `本章 ${chapterChangeCount} 处差异 · 全文 ${changeCount} 处差异（对照 ${comparisonLabel}）` : "正在读取对照版本"}
                onClick={() => setScope("changed")}
              >
                <GitCompareArrows size={15} strokeWidth={1.75} />
                本章变更<span className="count">{comparisonReady ? chapterChangeCount : "…"}</span>
              </button>
              <span className="chapter-change-total" title="全文变更总数">全文 <b data-change-count>{comparisonReady ? changeCount : "…"}</b></span>
            </div>
            <div className="toolbar-controls">
              <VersionComparisonPicker versions={versions} selected={selectedVersion}
                loading={comparing} baselineLabel={comparisonLabel}
                onSelect={id => {
                  setComparison(null);
                  setComparing(id !== "LAST");
                  setPrefs(previous => ({ ...previous, comparisonId: id, diff: true }));
                }}/>
              <div className="version-actions">
                <button type="button" className="btn quiet retain-btn" title="保留版本"
                  disabled={!access.canEdit} onClick={() => setSnapshot(true)}>
                  <BookmarkPlus size={15} strokeWidth={1.75} aria-hidden="true" />保留版本
                </button>
                {access.canEdit && <button type="button" className="btn quiet source-merge-trigger" title="合并修改"
                  disabled={working || Boolean(conflict)} onClick={() => setMergeDialog(sourceConflicts?.conflicts[0].id || "paste")}>
                  <GitMerge size={15} strokeWidth={1.75} aria-hidden="true" />合并修改
                </button>}
              </div>
              <button
                className={"diff-toggle " + (prefs.diff ? "on" : "")}
                onClick={() => setPrefs((p) => ({ ...p, diff: !p.diff }))}
                role="switch" aria-checked={prefs.diff}
                title={"显示相对「" + comparisonLabel + "」的新增和删除"}
              >
                <span className="toggle-dot" />显示修订
              </button>
              <button className={"diff-toggle " + (prefs.comments ? "on" : "")}
                role="switch" aria-checked={prefs.comments}
                title={prefs.comments ? "隐藏所有批注" : "显示所有批注"}
                onClick={() => setPrefs(previous => ({ ...previous, comments: !previous.comments }))}>
                <span className="toggle-dot" />显示批注
              </button>
            </div>
          </div>
          {toolbarOpen && <button type="button" className="toolbar-backdrop" tabIndex={-1}
            aria-label="关闭文稿工具" onClick={closeToolbar} />}
        </>}
        <div
          className={"sync-status " + syncStatus}
          title={syncLabel + (data.updatedAt ? " · 最近服务器同步 " + formatDate(data.updatedAt) : "")}
        >
          {syncStatus === "loading" ? (
            <LoaderCircle className="spin" size={15} strokeWidth={1.75} />
          ) : syncStatus === "saved" ? (
            <CloudCheck size={15} strokeWidth={1.75} />
          ) : syncStatus === "saving" ? (
            <CloudUpload size={15} strokeWidth={1.75} />
          ) : syncStatus === "conflict" ? (
            <TriangleAlert size={15} strokeWidth={1.75} />
          ) : (
            <WifiOff size={15} strokeWidth={1.75} />
          )}
          <span className="sync-status-label">{syncLabel}</span>
        </div>
        {hasPaper && !panelOpen && <button type="button" className="icon-btn right-panel-toggle" ref={panelTrigger}
          aria-label="打开右侧栏" title="打开右侧栏" aria-expanded={false}
          aria-description={unreadAnnotations ? `${unreadAnnotations} 条未读批注` : undefined}
          onClick={openPanel}>
          <PanelRightOpen size={16} strokeWidth={1.75} aria-hidden="true" />
          {unreadAnnotations > 0 && <span className="annotation-unread-badge" aria-hidden="true">{unreadAnnotations}</span>}
        </button>}
      </header>
      {mobileSidebarOpen && <button type="button" className="sidebar-backdrop" tabIndex={-1}
        aria-label="关闭目录" onClick={closeSidebar} />}
      <aside className="sidebar" id="studio-sidebar" aria-label="工作区导航">
        <div className="sidebar-heading">
          <span className="private-badge">
            <LockKeyhole size={11} aria-hidden="true" /> {access.owner ? people.length > 1 ? "已共享" : "仅自己" : "共享工作区"}
          </span>
          {access.owner && <ShareWorkspace workspaceId={workspace.id}/>}
          <button
            type="button"
            className="icon-btn sidebar-close"
            ref={sidebarClose}
            aria-label="收起目录"
            title="收起目录"
            onClick={closeSidebar}
          >
            <PanelLeftClose size={15} strokeWidth={1.75} />
          </button>
        </div>
        <div className="paper-card">
          <div className="paper-card-icon">
            <FileText size={19} strokeWidth={1.65} />
          </div>
          <div>
            <strong title={workspace.name}>{workspace.name}</strong>
            <span>英文主稿 · 中文协作</span>
          </div>
          <button
            className="icon-btn paper-source"
            aria-label="查看全文英文源码"
            title="查看全文英文源码"
            onClick={() => showSource("full")}
          >
            <Code2 size={14} strokeWidth={1.75} />
          </button>
        </div>
        <div className="sidebar-tabs" role="tablist" aria-label="Project navigation">
          <button id="contents-tab" role="tab" aria-selected={prefs.sidebarTab === "contents"} aria-controls="contents-panel" onClick={() => setPrefs(p => ({ ...p, sidebarTab: "contents" }))}>Contents</button>
          <button id="files-tab" role="tab" aria-selected={prefs.sidebarTab === "files"} aria-controls="files-panel" onClick={() => setPrefs(p => ({ ...p, sidebarTab: "files" }))}>Files</button>
        </div>
        <div className="sidebar-page contents-page" id="contents-panel" role="tabpanel" aria-labelledby="contents-tab" hidden={prefs.sidebarTab !== "contents"}>
        <nav>
          {chapters.map((c: string[], i: number) => (
            <div className="chapter-nav-row" key={c[0]}>
              <button
                className={
                  "chapter-link " +
                  (prefs.chapter === c[0] ? "active" : "")
                }
                onClick={() => selectChapter(c[0])}
              >
                <span className="chapter-number">
                  {c[0] === "abstract" ? "↗" : String(i + (chapters[0][0] === "abstract" ? 0 : 1)).padStart(2, "0")}
                </span>
                <span className="chapter-title">
                  {c[1]}
                </span>
                <SectionStatusDots status={chapterStatuses[c[0]]} showComments={prefs.comments} />
              </button>
              {blocks.some(block => block.chapter === c[0]) && <button
                className="chapter-source icon-btn"
                aria-label={"查看" + c[1] + "英文源码"}
                title={"查看" + c[1] + "英文源码"}
                onClick={() => showSource("chapter", c[0])}
              >
                <Code2 size={13} strokeWidth={1.75} />
              </button>}
            </div>
          ))}
        </nav>
        {hasReferences && <div className="reference-nav">
          <div className="chapter-nav-row">
            <button
              className={
                "reference-link " +
                (prefs.chapter === "references" ? "active" : "")
              }
              onClick={() => selectChapter("references")}
            >
              <BookOpen size={15} strokeWidth={1.75} />
              {labels.references}<span>{Object.keys(ctx.cites).length}</span>
            </button>
            <button
              className="chapter-source icon-btn"
              aria-label="查看参考文献源码"
              title="查看参考文献源码"
              onClick={() => showSource("chapter", "references")}
            >
              <Code2 size={13} strokeWidth={1.75} />
            </button>
          </div>
        </div>}
        </div>
        {/* Both tab panels stay mounted so switching tabs keeps the cached
            file tree and preview instead of flashing a spinner on every switch. */}
        <div className="sidebar-page" id="files-panel" role="tabpanel" aria-labelledby="files-tab" hidden={prefs.sidebarTab !== "files"}>
          <ProjectFiles key={workspace.id + ":" + (state?.manuscriptId || "empty")} doc={doc} workspaceId={workspace.id} active={prefs.sidebarTab === "files"} canManage={access.canManageFiles} onSource={() => showSource("full")} onToast={setToast}/>
        </div>
        <div className="sidebar-bottom">
          <input
            ref={importInput}
            hidden
            type="file"
            accept=".zip,.tex"
            onChange={(event) => {
              setImportFile(event.target.files?.[0] || null);
              setImportMain("");
              setImportCandidates([]);
              setImportError("");
            }}
          />
          <button disabled={!access.canManageFiles || !access.canEdit} onClick={() => importInput.current?.click()}>
            <span>导入 LaTeX 论文</span>
            <FileUp size={14} />
          </button>
          <button onClick={exportZip} disabled={working || !hasPaper}>
            <span>{working ? "正在准备文件…" : "导出 LaTeX 工程"}</span>
            <Download size={14} />
          </button>
        </div>
        <div className="sidebar-actions">
          {access.canViewMemory && <WorkspaceMemory key={workspace.id} workspaceId={workspace.id} workspaceName={workspace.name}/>}
          <AppearanceSettings workspaceId={workspace.id} userId={user.id} />
          <Account flush={doc.flush} workspaceId={workspace.id} user={people.find(person=>person.id===user.id)||user} canUseAgent={access.canUseAgent} onProfileChange={()=>void loadPeople()} />
        </div>
      </aside>
      <main className={"main" + (outline.length > 1 ? " has-section-navigation" : "")} inert={mobileSidebarOpen}>
        <SectionNavigation entries={outline} scroller={scroller} blockStatuses={blockStatuses} showComments={prefs.comments} />
        {(status === "offline" || status === "conflict" || error) && (
          <div className="status-banner">
            <TriangleAlert size={15} strokeWidth={1.75} />
            {error ||
              (status === "conflict"
                ? "另一处也修改了这段文字。请合并后继续同步。"
                : "网络暂时断开。修改已留在此浏览器，连接恢复后继续同步。")}
            <button onClick={() => doc.flush()}>重试同步</button>
          </div>
        )}
        {sourceConflicts && <div className="merge-conflict-banner">
          <span className="merge-conflict-dot" aria-hidden="true" />
          <span role="status">{sourceConflicts.conflicts.length} 处合并冲突</span>
          <button type="button" className="btn quiet" onClick={() => setMergeDialog(sourceConflicts.conflicts[0].id)}>
            查看冲突
          </button>
        </div>}
        <div
          className="document-scroll"
          ref={scroller}
          tabIndex={-1}
          style={{ "--paper-zoom": zoom / 100 } as React.CSSProperties}
        >
          {!hasPaper ? (
            <section className="workspace-empty" aria-label="空白工作区">
              <h1>{workspace.name}</h1>
              <FileUp size={30} strokeWidth={1.35} />
              <h2>导入论文</h2>
              <p>支持 LaTeX 项目 ZIP 和 .tex 文件</p>
              <button className="btn primary" onClick={() => importInput.current?.click()}>
                <FileUp size={15} strokeWidth={1.75} />选择论文文件
              </button>
            </section>
          ) : (<>
          <div className="document-masthead">
            <h1>{documentMetadata.title || seed.filename}</h1>
            {documentMetadata.authors && (
              <p className="paper-authors">{documentMetadata.authors}</p>
            )}
            <div className="manuscript-meta">
              <span>{seed.filename}</span>
              <i />
              <span>英文为主稿</span>
            </div>
          </div>
          <div className="select-shell mobile-chapters-shell">
            <select
              className="mobile-chapters"
              aria-label="选择章节"
              value={prefs.chapter}
              onChange={(e) => {
                setPrefs((p) => ({ ...p, chapter: e.target.value }));
                setScope("all");
              }}
            >
              {chapters.map((c: string[]) => (
                <option key={c[0]} value={c[0]}>
                  {c[1]}
                </option>
              ))}
              {hasReferences && <option value="references">{labels.references}</option>}
            </select>
            <ChevronDown size={14} strokeWidth={1.75} className="select-chevron" aria-hidden="true" />
          </div>
          <div className="reading-heading" id="reading-heading">
            <div>
              <h2>
                {prefs.chapter === "references"
                  ? labels.references
                  : scope === "changed"
                    ? "本章变更"
                    : chapter[1]}
                <span>
                  {prefs.chapter === "references"
                    ? Object.keys(ctx.cites).length + " 篇"
                    : visible.length + " 个区块"}
                </span>
              </h2>
            </div>
            <div className="baseline-label">
              <GitCompareArrows size={14} strokeWidth={1.75} />
              <span>
                对照基准<b>{activeComparison ? comparisonLabel : prefs.comparisonId === "LAST" ? "最近保留版本 · " + comparisonLabel : comparisonLabel}</b>
              </span>
            </div>
          </div>
          {prefs.chapter === "references" ? (
            <div className="bibliography-list">
              {Object.entries(ctx.cites).sort(([, a], [, b]) => a - b).map(([key, n]) => (
                <article key={key} id={"ref-" + key}>
                  <span>[{n as number}]</span>
                  <div>
                    <h3>{ctx.bibliography[key]?.title || key}</h3>
                    <p>{ctx.bibliography[key]?.author}</p>
                    <small>
                      {ctx.bibliography[key]?.journal} ·{" "}
                      {ctx.bibliography[key]?.year}
                    </small>
                    {ctx.bibliography[key]?.doi && (
                      <a
                        href={"https://doi.org/" + ctx.bibliography[key].doi}
                        target="_blank"
                        rel="noreferrer"
                      >
                        DOI <ArrowUpRight size={12} />
                      </a>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <>
              <div className="column-headings">
                <div>
                  <span className="lang-tag">EN</span>
                  <strong>英文原文</strong>
                  <span className="source-tag">主稿</span>
                  <small>直接编辑，同步 LaTeX</small>
                </div>
                <div>
                  <span className="lang-tag">中</span>
                  <strong>中文对照</strong>
                  <small>{untranslated.length && untranslated.length === blocks.filter((b) => isReadingBlock(b, state?.blocks[b.id]) && !["title", "author"].includes(b.type)).length
                    ? (access.canUseAgent ? "尚无译文，可通过 Agent 翻译" : "尚无译文")
                    : "中文修改后需核对英文"}</small>
                </div>
              </div>
              <div className="paper-content">
                {visible.length === 0 ? (
                  <div className="empty-section">
                    <CheckCheck size={28} strokeWidth={1.35} />
                    <h3>
                      {scope === "changed"
                        ? "本章尚无新变更"
                        : "这一节等待继续写作"}
                    </h3>
                    <p>
                      {scope === "changed"
                        ? "当前文字与对照版本一致。"
                        : "可从左侧目录继续浏览全文。"}
                    </p>
                  </div>
                ) : (
                  visible.map((row) => {
                    const { block: b, content } = row;
                    const conflicts = row.removed ? undefined : sourceConflicts?.byBlock.get(b.id);
                    const displayNumber = row.removed ? undefined : displayNumbers.get(b.id);
                    const historyLabel = blockHistoryLabels.get(b.type);
                    const rowContext = row.removed ? comparisonContext : ctx;
                    const rowSync = row.removed || !state ? content.sync : contentSync(content, state.baseline[b.id] || content);
                    const needsAlignment = !row.removed && Boolean(content.zh.trim()) && rowSync !== "aligned";
                    const savedContent = state?.baseline[b.id];
                    const canRestore = access.canEdit && !row.removed && savedContent &&
                      (content.en !== savedContent.en || content.zh !== savedContent.zh);
                    return (
                      <section
                        id={"row-" + b.id}
                        key={b.id}
                        className={"paragraph-row row-" + b.type + (row.removed ? " comparison-removed-row" : "")}
                        data-display-number={displayNumber}
                        onFocus={event => {
                          if (!row.removed && event.target.isContentEditable) setEditingBlockId(b.id);
                        }}
                        onBlur={event => {
                          if (!event.currentTarget.contains(event.relatedTarget)) {
                            setEditingBlockId(previous => previous === b.id ? undefined : previous);
                          }
                        }}
                      >
                        <div className="row-gutter">
                          <span title={(displayNumber === undefined ? "对照区块" : "区块 " + formatBlockNumber(displayNumber)) + " · ID " + b.id}>
                            {formatBlockNumber(displayNumber) || "−"}
                          </span>
                          {conflicts?.length ? <button type="button" className="merge-conflict-pin"
                            title="查看此处合并冲突" aria-label="查看此处合并冲突"
                            onClick={() => setMergeDialog(conflicts[0].id)}>
                            <span className="merge-conflict-dot" aria-hidden="true" />
                          </button> : null}
                        </div>
                        {(["en", "zh"] as Lang[]).map((lang) => (
                          <Editor
                            key={b.id + lang}
                            block={b}
                            lang={lang}
                            value={content[lang]}
                            base={row.baseline[lang]}
                            annotationBase={row.annotationBase[lang]}
                            tracking={{base:row.baseline.changeTracking?.[lang],current:content.changeTracking?.[lang],updatedAt:content.updatedAt,humanAttributionOnly:state?.humanAttributionOnly}}
                            ctx={rowContext}
                            showDiff={showDiff}
                            showComments={prefs.comments}
                            conflicts={lang === "en" ? conflicts : undefined}
                            readOnly={row.removed || !access.canEdit}
                            annotationSelectable={!row.removed}
                            comments={activeComments.filter(
                              (c) => c.blockId === row.commentsId && c.lang === lang,
                            )}
                            onChange={(v) => change(b, lang, v)}
                            onSource={() => {
                              setSource({ id: b.id, lang });
                              setSourceMode("block");
                            }}
                            onHistory={lang === "en" && historyLabel ? () => {
                              const manuscriptId = (row.removed && activeComparison ? activeComparison.manuscriptId : state?.manuscriptId) || "initial";
                              const query = new URLSearchParams({ block: row.sourceId, manuscript: manuscriptId });
                              setBlockHistory({ url: api("/api/versions?" + query), displayNumber: formatBlockNumber(displayNumber) || "", label: historyLabel });
                            } : undefined}
                            onAtom={(raw) =>
                              setAtom({ id: b.id, lang, raw, value: raw, type: b.type === "math" ? "math" : "paragraph" })
                            }
                            onSelect={capture}
                            onComment={comment => locateComment(comment, true)}
                            onImage={setImage}
                            onReference={(k, deleted) => {
                              const cited = deleted ? baselineRenderContext(rowContext) : rowContext;
                              setReference({
                                key: k,
                                ...cited.bibliography?.[k],
                                number: cited.cites[k],
                              });
                            }}
                          />
                        ))}
                        {(needsAlignment || canRestore) && <div className="paragraph-actions">
                          {needsAlignment && <div className="sync-row">
                            <Languages size={13} strokeWidth={1.75} />
                            <span>
                              {rowSync === "zh-pending"
                                ? "中文已修改 · 待同步到英文主稿"
                                : "英文已修改 · 请核对中文对照"}
                            </span>
                            <button
                              onClick={() =>
                                doc.enqueue({ kind: "align", blockId: b.id })
                              }
                            >
                              已核对一致 <Check size={12} strokeWidth={1.85} />
                            </button>
                          </div>}
                          {canRestore && <button type="button" className="paragraph-revert"
                            title={`恢复到「${state!.checkpoint.label}」`}
                            disabled={Boolean(revertingBlock) || working || status === "conflict"}
                            onClick={() => {
                              setParagraphRestoreError("");
                              setParagraphRestore({
                                actionId: crypto.randomUUID(), manuscriptId: state!.manuscriptId,
                                blockId: b.id, display: displayNumber, baselineId: state!.checkpoint.id, label: state!.checkpoint.label,
                                baseContent: { en: content.en, zh: content.zh },
                              });
                            }}>
                            <RotateCcw size={13} strokeWidth={1.75} />恢复本段中英文
                          </button>}
                        </div>}
                      </section>
                    );
                  })
                )}
              </div>
            </>
          )}
          </>)}
        </div>
        <footer className="statusbar">
          <span>
            <span className="live-dot" />
            工作稿 <b>r{data.revision}</b>
            <span className="footer-separator">/</span>
            <span className="statusbar-message">
              {!hasPaper ? "尚未导入论文" : pending.length
                ? pending.length + " 段中文待同步"
                : untranslated.length ? untranslated.length + " 个区块待翻译"
                : "中英对照已就绪"}
            </span>
          </span>
          <div>
            <span className="legend-add">新增</span>
            <span className="legend-delete">删除</span>
            {prefs.comments && <span className="legend-comment">批注</span>}
            {hasPaper && <>
              <SectionStatusLegend showComments={prefs.comments} showAi={!state?.humanAttributionOnly} />
              <details className="statusbar-legend-menu">
                <summary>目录图例</summary>
                <SectionStatusLegend showComments={prefs.comments} showAi={!state?.humanAttributionOnly} />
              </details>
            </>}
            <button
              className="status-zoom"
              onClick={() => setZoom((z) => (z >= 120 ? 90 : z + 10))}
              title="调整字号"
            >
              <ZoomIn size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{zoom}%</span>
            </button>
          </div>
        </footer>
      </main>
      {panel && panelOpen && (
        <aside className="right-panel" id="studio-right-panel" aria-label="右侧栏" data-panel-mode={panel} inert={mobileSidebarOpen}>
          <div className="panel-head">
            <div className="sidebar-tabs panel-tabs" ref={panelTabList} role="tablist" aria-label="右侧栏分栏">
              {panelTabs.map(({ id, label, Icon }) => (
                <button key={id} type="button" id={`right-panel-tab-${id}`} role="tab"
                  aria-label={label} title={label}
                  aria-description={id === "comments" && unreadAnnotations ? `${unreadAnnotations} 条未读` : undefined}
                  aria-selected={panel === id} aria-controls="right-panel-content"
                  tabIndex={panel === id ? 0 : -1}
                  disabled={id === "comments" && !prefs.comments}
                  onKeyDown={event => navigatePanelTabs(event, id)}
                  onClick={() => {
                    setPanel(id);
                    if (id === "search") requestAnimationFrame(() => panelSearch.current?.focus({ preventScroll: true }));
                  }}
                >
                  <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                  {id === "comments" && unreadAnnotations > 0 && <span className="annotation-unread-dot" aria-hidden="true" />}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="icon-btn panel-close"
              aria-label="收起右侧栏" title="收起右侧栏"
              onClick={closePanel}
            >
              <PanelRightClose size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="right-panel-body" id="right-panel-content" role="tabpanel"
            aria-labelledby={`right-panel-tab-${panel}`} key={panel}>
          {panel === "comments" ? (
            <>
              <div className="panel-subhead annotation-filter-bar">
                {showDeleted ? <span>已删除批注 · {deletedComments.length}</span> : <div className="annotation-filters" role="group" aria-label="批注筛选">
                  {commentFilters.map(filter => <button key={filter.id} type="button"
                    ref={commentFilter === filter.id ? activeCommentFilter : undefined}
                    aria-pressed={commentFilter === filter.id} onClick={() => setCommentFilter(filter.id)}>
                    {filter.label}
                    {filter.id === "all" && ` ${activeComments.length}`}
                    {filter.id === "unread" && unreadAnnotations > 0 && ` ${unreadAnnotations}`}
                  </button>)}
                </div>}
                <div className="comment-list-controls">
                  <button className="icon-btn" title={showDeleted ? "返回批注列表" : "查看已删除批注"} aria-label={showDeleted ? "返回批注列表" : "查看已删除批注"} onClick={() => setShowDeleted(value => !value)}>
                    {showDeleted ? <ArrowLeft size={14} strokeWidth={1.75} /> : <Trash2 size={14} strokeWidth={1.75} />}
                  </button>
                </div>
              </div>
              <div className="panel-scroll">
                {visibleComments.length === 0 && (
                  <div className="empty-panel">
                    <MessageSquare size={28} strokeWidth={1.35} />
                    <h4>{commentEmptyTitle}</h4>
                    {!showDeleted && commentFilter === "all" && <p>选中中英文文字，点击批注图标添加批注。</p>}
                  </div>
                )}
                {(pendingCard ? [...visibleComments, pendingCard] : visibleComments)
                  .map((c) => {
                    const replyIndicator = annotationReplyIndicator(c);
                    const unread = annotationReads.threads.get(c.id);
                    return (
                      <article
                        key={c.id}
                        hidden={c === pendingCard}
                        data-comment-card={c.id}
                        data-reply-origins={replyIndicator.origins}
                        aria-label={replyIndicator.label ? c.body + " " + replyIndicator.label : c.body}
                        className={
                          "comment-card origin-" + commentOrigin(c) + " " +
                          (selectedComment === c.id ? "selected" : "") +
                          (c.resolvedAt && !c.deletedAt ? " resolved" : "") + (c.deletedAt ? " deleted" : "")
                        }
                        tabIndex={0}
                        onClick={(event) => {
                          if (!(event.target as HTMLElement).closest("button,textarea,input,select,a,form,label,[data-reply-id]")) locateComment(c);
                        }}
                        onKeyDown={(event) => {
                          if (event.target === event.currentTarget && ["Enter", " "].includes(event.key)) {
                            event.preventDefault(); locateComment(c);
                          }
                        }}
                      >
                        <div className="comment-author">
                          <CommentIdentity comment={c} participants={people} workspaceId={workspace.id} mayChange={commentOrigin(c)==="ai" && canManageComment(c)} onChange={provider=>void doc.immediate({kind:"annotation_model",commentId:c.id,modelProvider:provider}).catch(cause=>setToast((cause as Error).message))}/>
                          {unread?.original && <span className="annotation-unread-dot" role="img" aria-label="未读批注" title="未读批注" />}
                          <time>{formatDate(c.createdAt)}</time>
                          {!c.deletedAt && canManageComment(c) && <button className="comment-delete" title="删除批注" aria-label="删除批注" disabled={Boolean(changingComment) || working || !!conflict} onClick={event => {
                            event.stopPropagation(); void changeCommentVisibility(c);
                          }}>
                            <Trash2 size={14} />
                          </button>}
                        </div>
                        <button
                          className="comment-quote"
                          onClick={() => locateComment(c)}
                        >
                          <span>
                            {c.lang === "en" ? "EN" : "中"} · {c.blockId}
                          </span>
                          {c.quote || "整段批注"}
                        </button>
                        <div className="comment-body">
                          {!c.deletedAt && editingComment?.id === c.id ? (
                            <form onSubmit={event => {
                              event.preventDefault();
                              if (!editingComment.body.trim()) return;
                              doc.enqueue({ kind: "annotation", commentId: c.id, body: editingComment.body });
                              setEditingComment(null);
                            }}>
                              <textarea
                                className="comment-edit-input"
                                aria-label="编辑批注内容"
                                autoFocus
                                value={editingComment.body}
                                onKeyDown={submitOnEnter}
                                onChange={(event) =>
                                  setEditingComment({
                                    id: c.id,
                                    body: event.target.value,
                                  })
                                }
                              />
                              <button type="submit" className="btn" disabled={!editingComment.body.trim()}>
                                更新批注
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                onClick={() => setEditingComment(null)}
                              >
                                取消
                              </button>
                            </form>
                          ) : (
                            <p>{c.body}</p>
                          )}
                        </div>
                        <AnnotationReplies replies={c.replies} participants={people} workspaceId={workspace.id}
                          unread={unread?.replies} onRead={reply => readReply(c, reply)} />
                        {c.deletedAt ? <>
                          <ResolutionResult comment={c} resultExpanded={expandedResolutions.has(c.id)} onResultExpandedChange={expanded => expandResolution(c.id, expanded)} participants={people} workspaceId={workspace.id} mayChangeHandlerModel={canChangeHandlerModel(c)} onHandlerModelChange={provider => changeHandlerModel(c, provider)}/>
                          <div className="comment-footer">
                            <span>已删除 · {formatDate(c.deletedAt)}</span>
                            <button disabled={!canManageComment(c) || Boolean(changingComment) || working || !!conflict} onClick={() => void changeCommentVisibility(c, true)}>
                              <RotateCcw size={12} />恢复批注
                            </button>
                          </div>
                        </> : <CommentResolution
                          comment={c}
                          participants={people}
                          workspaceId={workspace.id}
                          mayChangeHandlerModel={canChangeHandlerModel(c)}
                          onHandlerModelChange={provider => changeHandlerModel(c, provider)}
                          resultExpanded={expandedResolutions.has(c.id)}
                          onResultExpandedChange={expanded => expandResolution(c.id, expanded)}
                          disabled={!canManageComment(c) || working || !!conflict}
                          replyDisabled={working || !!conflict}
                          onReply={access.canComment ? async (body, actionId) => {
                            await doc.immediate({ kind: "annotation_reply", commentId: c.id, body }, actionId);
                            setToast("追评已发送");
                          } : undefined}
                          onChange={(resolution) => doc.enqueue({
                            kind: "annotation", commentId: c.id, resolution,
                            baseResolution: c.resolution || "", baseResolvedAt: c.resolvedAt || "",
                          })}
                          onComplete={async (resolution) => {
                            await doc.immediate({
                              kind: "resolve", commentId: c.id, resolution,
                              baseResolution: resolution, baseResolvedAt: c.resolvedAt || "",
                            });
                            setToast("批注已处理，保留版本时一并归档");
                          }}
                        >
                          {canManageComment(c) && <button
                            onClick={() =>
                              setEditingComment({ id: c.id, body: c.body })
                            }
                          >
                            编辑
                          </button>}
                          {c.resolvedAt ? (
                            <>
                              <span>
                                <CheckCheck size={13} />
                                已完成 · 待收入版本
                              </span>
                              {canManageComment(c) && <button
                                onClick={() =>
                                  doc.enqueue({
                                    kind: "annotation",
                                    commentId: c.id,
                                    annotationStatus: "open",
                                  })
                                }
                              >
                                重新打开
                              </button>}
                            </>
                          ) : null}
                        </CommentResolution>}
                      </article>
                    );
                  })}
              </div>
            </>
          ) : panel === "search" ? (
            <>
              <div className="panel-subhead search-toolbar">
                <div className="search-term">
                  <input ref={panelSearch} aria-label="搜索全文" placeholder="搜索全文…"
                    value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing && searchMatches.length) locateMatch(searchMatches[0]);
                    }} />
                  {searchQuery && <button type="button" className="icon-btn search-clear" aria-label="清除搜索词"
                    title="清除搜索词" onClick={() => { setSearchQuery(""); panelSearch.current?.focus(); }}>
                    <X size={13} strokeWidth={1.75} />
                  </button>}
                  <button type="button" className="btn quiet" disabled={!searchMatches.length} onClick={() => locateMatch(searchMatches[0])}>
                    定位首处
                  </button>
                </div>
                <div className="search-options">
                  <button type="button" aria-pressed={caseSensitive} aria-label="区分大小写" title="区分大小写"
                    className={caseSensitive ? "active" : ""} onClick={() => setCaseSensitive(value => !value)}>
                    Aa
                  </button>
                  <button type="button" aria-pressed={wholeWord} aria-label="全字匹配" title="全字匹配"
                    className={wholeWord ? "active" : ""} onClick={() => setWholeWord(value => !value)}>
                    |ab|
                  </button>
                  {searchMatches.length > 0 && <span className="search-match-count" role="status">{searchMatches.length} 处匹配</span>}
                  {access.canEdit && <button type="button" className="search-replace-toggle"
                    aria-expanded={showReplace} aria-controls="search-replace-options" onClick={() => setShowReplace(value => !value)}>
                    替换 <ChevronDown size={13} strokeWidth={1.75} />
                  </button>}
                </div>
                {showReplace && access.canEdit && <div className="search-replace" id="search-replace-options">
                  <input aria-label="替换为" placeholder="留空将删除命中文字"
                    value={replaceValue} onChange={(event) => setReplaceValue(event.target.value)} />
                  <button type="button" className="btn quiet" disabled={!searchMatches.length || batchBusy || !!conflict}
                    onClick={() => prepareReplacement(searchMatches)}>
                    替换全部
                  </button>
                </div>}
                {(replaceNotice || replaceError && !replacePreview) && <div className="search-feedback">
                  {replaceNotice && <span role="status">{replaceNotice}</span>}
                  {replaceUndo && replaceUndo.manuscriptId === state?.manuscriptId && access.canEdit && <button type="button" ref={undoReplacement}
                    disabled={batchBusy || !!conflict} onClick={() => void submitReplacement(replaceUndo, true)}>
                    撤销本次替换
                  </button>}
                  {replaceError && !replacePreview && <p role="alert">{replaceError}</p>}
                </div>}
              </div>
              <div className="panel-scroll" ref={searchResults} onScroll={event => { searchScrollTop.current = event.currentTarget.scrollTop; }}>
                {searchMatches.length ? (
                  <div className="search-results">
                    {searchMatches.map((match) => (
                      <article className="search-result" key={JSON.stringify([match.blockId, match.lang, match.occurrence])}>
                        <button type="button" className="search-result-locate" onClick={() => locateMatch(match)}>
                          <span className="search-result-meta">
                            <code>{match.display === undefined ? "−" : formatBlockNumber(match.display)}</code>
                            <i>{match.lang.toUpperCase()}</i>
                          </span>
                          <span className="search-result-snippet" lang={match.lang === "zh" ? "zh-CN" : "en"}>
                            {match.before}<mark>{match.found}</mark>{match.after}
                          </span>
                        </button>
                        {showReplace && access.canEdit && <button type="button" className="btn quiet search-result-replace"
                          disabled={batchBusy || !!conflict} onClick={() => prepareReplacement([match])}>
                          替换
                        </button>}
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="panel-subhead">{searchQuery.trim() ? "没有找到匹配内容" : "在上方输入搜索词开始搜索"}</div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="panel-subhead">
                工作状态自动保存。版本用于回溯。
              </div>
              <div className="panel-scroll">
                <div className="history-timeline-card">
                  <div className="history-card-header">
                    <div className="history-card-top">
                      <div className="history-card-heading">
                        <span className={"history-status-dot-ring" + (lastChanged.length > 0 ? " dirty" : " synced")} aria-hidden="true">
                          <span className="live-dot" />
                        </span>
                        <div className="history-card-titles">
                          <h4>当前工作稿</h4>
                          <p>{lastChanged.length > 0 ? `${lastChanged.length} 个区块较最近保留版本有改动` : "与最近保留版本保持同步"}</p>
                        </div>
                      </div>
                      <span className={"history-pill " + (lastChanged.length > 0 ? "pill-warning" : "pill-success")}>
                        {lastChanged.length > 0 ? "未保留" : "最新"}
                      </span>
                    </div>
                    <div className="history-card-actions-bar">
                      <button
                        type="button"
                        className="history-collapse-trigger"
                        aria-expanded={timelineOpen}
                        onClick={() => setTimelineOpen((open) => !open)}
                      >
                        <span>{timelineOpen ? "收起版本时间线" : "展开版本时间线"}</span>
                        <b>{versions.length}</b>
                        <ChevronDown size={13} strokeWidth={1.75} className="history-collapse-chevron" aria-hidden="true" />
                      </button>
                      <button type="button" className="btn primary history-retain-btn" onClick={() => setSnapshot(true)}>
                        <Plus size={13} strokeWidth={1.85} />
                        保留
                      </button>
                    </div>
                  </div>
                  <div className={"history-card-collapsible" + (timelineOpen ? " open" : "")} aria-hidden={!timelineOpen}>
                    <div className="history-card-collapsible-inner">
                      <div className="history-card-panel">
                        {versions.length > 0 ? (
                          <div className="history-timeline">
                            <div className="history-timeline-spine" aria-hidden="true" />
                            {versions.map((v, index) => {
                              const isBaseline = v.id === (activeComparison?.version.id || state!.checkpoint.id);
                              const isLatest = index === 0;
                              const summary = v.summary;
                              const hasAnyMetric = summary && (summary.resolvedHuman > 0 || summary.resolvedAi > 0 || summary.changesHuman > 0 || summary.changesAi > 0);
                              return (
                                <article key={v.id} className={"history-timeline-item" + (isBaseline ? " is-baseline" : "")}>
                                  <div className={"history-timeline-node" + (isBaseline ? " baseline" : isLatest ? " latest" : "")} aria-hidden="true">
                                    <span className="history-timeline-node-dot" />
                                  </div>
                                  <div className="history-timeline-body">
                                    <div className="history-timeline-sub">
                                      <span>{v.number ? v.number + " · " : ""}{formatDate(v.createdAt)}</span>
                                      {isBaseline && <em>当前对照基准</em>}
                                    </div>
                                    <div className="history-badges">
                                      {summary ? (
                                        <>
                                          {summary.resolvedHuman > 0 && (
                                            <span className="history-pill pill-human-note" title={`人工已解决批注 ${summary.resolvedHuman} 条`}>
                                              <CheckCheck size={10} strokeWidth={2} aria-hidden="true" />
                                              人工解决 {summary.resolvedHuman}
                                            </span>
                                          )}
                                          {summary.resolvedAi > 0 && (
                                            <span className="history-pill pill-ai-note" title={`AI 已解决批注 ${summary.resolvedAi} 条`}>
                                              <CheckCheck size={10} strokeWidth={2} aria-hidden="true" />
                                              AI 解决 {summary.resolvedAi}
                                            </span>
                                          )}
                                          {summary.changesHuman > 0 && (
                                            <span className="history-pill pill-human-edit" title={`人工正文变更 ${summary.changesHuman} 处`}>
                                              <FilePenLine size={10} strokeWidth={1.85} aria-hidden="true" />
                                              人工变更 {summary.changesHuman}
                                            </span>
                                          )}
                                          {summary.changesAi > 0 && (
                                            <span className="history-pill pill-ai-edit" title={`AI 正文变更 ${summary.changesAi} 处`}>
                                              <GitCompareArrows size={10} strokeWidth={1.85} aria-hidden="true" />
                                              AI 变更 {summary.changesAi}
                                            </span>
                                          )}
                                          {!hasAnyMetric && (
                                            <span className="history-pill pill-neutral">
                                              {v.id === "original"
                                                ? "初始导入"
                                                : summary.openHuman + summary.openAi > 0
                                                  ? `待处理 ${summary.openHuman + summary.openAi}`
                                                  : !summary.changesAvailable
                                                    ? "历史快照"
                                                    : "无记录变更"}
                                            </span>
                                          )}
                                        </>
                                      ) : (
                                        <span className="history-pill pill-neutral">{v.number || "历史"}</span>
                                      )}
                                    </div>
                                    <h4>{v.label}</h4>
                                    <div className="history-timeline-actions">
                                      <div className="history-timeline-action-buttons">
                                        <button type="button" onClick={() => openVersionPreview(v)}>
                                          查看 <ArrowUpRight size={12} strokeWidth={1.75} />
                                        </button>
                                        <button type="button" onClick={() => setRestoring(v)}>
                                          <RotateCcw size={12} strokeWidth={1.75} />
                                          恢复
                                        </button>
                                        {access.canEdit && v.id !== "original" && (
                                          <button
                                            type="button"
                                            title="重命名此版本"
                                            aria-label={"重命名版本 " + (v.number || v.label)}
                                            onClick={() => { setRenamingVersion(v); setRenameLabel(v.label); }}
                                          >
                                            <PenLine size={12} strokeWidth={1.75} />
                                            重命名
                                          </button>
                                        )}
                                      </div>
                                      {summary && summary.contributors.length > 0 && (
                                        <VersionAuthorStack contributors={summary.contributors} participants={people} workspaceId={workspace.id} size={20} />
                                      )}
                                    </div>
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="history-timeline-empty">暂无保留的历史版本。</p>
                        )}
                        <div className="history-card-separator" />
                        <p className="history-card-footer">
                          共 <span>{versions.length}</span> 个版本节点 · 对照 <span>{comparisonLabel}</span>
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
          </div>
        </aside>
      )}
      {prefs.comments && selection && !composer && (
        <button
          className="selection-bubble"
          type="button"
          aria-label="添加批注"
          ref={(element) => { annotationPopover.current = element; }}
          style={{ visibility: "hidden" }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setComposer(true);
            setCommentText("");
          }}
        >
          <FilePenLine size={19} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
      {prefs.comments && composer && selection && (
        <div
          className="annotation-composer"
          ref={(element) => { annotationPopover.current = element; }}
          style={{ visibility: "hidden" }}
        >
          <div>
            <strong>添加批注</strong>
            <button className="icon-btn" onClick={() => setComposer(false)}>
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
          <blockquote>{selection.quote.slice(0, 180)}</blockquote>
          <textarea
            ref={commentInput}
            aria-label="批注内容"
            placeholder="输入批注…"
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                addComment();
              }
            }}
          />
          <footer>
            <span>Enter 确认 · Shift + Enter 换行</span>
            <button
              className="btn primary"
              onClick={addComment}
              disabled={!commentText.trim()}
            >
              确定
            </button>
          </footer>
        </div>
      )}
      {source && (
        <SourceDialog
          readOnly={!access.canEdit}
          doc={doc} source={source} mode={sourceMode}
          scope={sourceMode === "full" ? "full" : sourceMode === "chapter" && source.chapter === "references" ? "bib" : "chapter"}
          caption={sourceCaption} value={sourcePreview}
          wrapLines={prefs.sourceWrapLines}
          onWrapLinesChange={enabled => setPrefs(previous => ({ ...previous, sourceWrapLines: enabled }))}
          onMode={setSourceMode} onClose={() => setSource(null)}
          onBlockChange={value => { const block = blocks.find(b => b.id === source.id); if (block) change(block,source.lang,value); }}
          onDownload={download}
        />
      )}
      {mergeDialog === "paste" && access.canEdit && <SourceMergeDialog doc={doc}
        workspaceId={workspace.id} baselineLabel={state!.checkpoint.label}
        onClose={() => setMergeDialog(null)} onApplied={result => {
          setMergeDialog(null);
          const count = result.state.sourceConflicts?.length ?? 0;
          setToast(count ? `已合并到工作稿，${count} 处冲突待处理` : "已合并到工作稿");
        }} />}
      {activeSourceConflict && sourceConflicts && <SourceConflictDialog
        conflict={activeSourceConflict} index={conflictIndex} count={sourceConflicts.conflicts.length}
        doc={doc} canEdit={access.canEdit} onClose={() => setMergeDialog(null)}
        onNavigate={index => setMergeDialog(sourceConflicts.conflicts[index].id)}
        onLocate={id => {
          setMergeDialog(null);
          if (window.matchMedia(narrowPanel).matches) returnToDocument();
          go(id);
        }}
        onResolved={result => {
          const next = result.state.sourceConflicts;
          setMergeDialog(next?.[conflictIndex]?.id ?? next?.at(-1)?.id ?? null);
          if (!next?.length) setToast("合并冲突已全部处理");
        }} />}
      {blockHistory && <BlockHistory key={blockHistory.url} {...blockHistory} onClose={() => setBlockHistory(null)} />}
      {removedBlockId && state!.removedBlocks?.[removedBlockId] && (
        <Modal title="已移除的段落" wide onClose={() => setRemovedBlockId("")}>
          <p>源码修改移除了此段落，原译文与批注仍保留。</p>
          <div className="source-removed-preview">
            <div className="source-preview-heading"><h4>英文源码 · {removedBlockId}</h4><CopyButton text={state!.removedBlocks[removedBlockId].content.en}/></div>
            <pre>{state!.removedBlocks[removedBlockId].content.en}</pre>
            {state!.removedBlocks[removedBlockId].content.zh && <><h4>中文对照</h4><pre>{state!.removedBlocks[removedBlockId].content.zh}</pre></>}
          </div>
        </Modal>
      )}
      {replacePreview && <Modal title={replacePreview.replacement ? "确认替换" : "确认删除命中文字"}
        onClose={() => { if (!batchBusy) { setReplacePreview(null); setReplaceError(""); } }}>
        <p>共 {replacePreview.total} 处 · 英文 {replacePreview.count.en} 处 · 中文 {replacePreview.count.zh} 处</p>
        <div className="replace-examples" aria-label="替换预览">
          {replacePreview.examples.map((match, index) => <p key={index} lang={match.lang === "zh" ? "zh-CN" : "en"}>
            {match.before}<del>{match.found}</del>{replacePreview.replacement && <ins>{replacePreview.replacement}</ins>}{match.after}
          </p>)}
        </div>
        {replaceError && <p role="alert" className="edit-error">{replaceError}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" data-dialog-autofocus disabled={batchBusy} onClick={() => {
            setReplacePreview(null);
            setReplaceError("");
          }}>取消</button>
          <button type="button" className="btn primary" disabled={batchBusy || !access.canEdit}
            onClick={() => void submitReplacement(replacePreview)}>
            {batchBusy ? "正在保存…" : replacePreview.replacement ? "确认替换" : "确认删除"}
          </button>
        </div>
      </Modal>}
      {paragraphRestore && <Modal title="恢复本段中英文"
        onClose={() => { if (!revertingBlock) setParagraphRestore(null); }}>
        <p>{paragraphRestore.display === undefined ? "本段" : `区块 ${formatBlockNumber(paragraphRestore.display)}`}的中英文将恢复到最近保留版本「{paragraphRestore.label}」。</p>
        {paragraphRestoreError && <p role="alert" className="edit-error">{paragraphRestoreError}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" data-dialog-autofocus disabled={Boolean(revertingBlock)}
            onClick={() => setParagraphRestore(null)}>取消</button>
          <button type="button" className="btn primary" disabled={Boolean(revertingBlock) || !access.canEdit}
            onClick={() => void revertParagraph(paragraphRestore)}>
            {revertingBlock ? "正在恢复…" : "恢复中英文"}
          </button>
        </div>
      </Modal>}
      {snapshot && (
        <Modal
          title="保留版本"
          onClose={() => setSnapshot(false)}
        >
          <p>
            当前文字与批注会成为可回溯的版本。「最近保留版本」将指向此版本。已选的历史对照版本保持不变。
          </p>
          <label className="field-label">
            版本名称
            <input
              data-dialog-autofocus
              placeholder="例如：方法章节第一轮修订"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") retain();
              }}
            />
          </label>
          <div className="modal-note">
            <CloudCheck size={15} strokeWidth={1.75} />
            日常修改已自动保存，无需靠此按钮保存。
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setSnapshot(false)}>
              继续编辑
            </button>
            <button className="btn primary" onClick={retain} disabled={working}>
              {working ? (
                <LoaderCircle className="spin" size={14} strokeWidth={1.75} />
              ) : (
                <BookmarkPlus size={14} strokeWidth={1.75} />
              )}
              保留版本
            </button>
          </div>
        </Modal>
      )}
      {restoring && (
        <Modal title="恢复到这个版本？" onClose={() => setRestoring(null)}>
          <p>
            恢复至「{restoring.label}
            」。当前文字、译文和批注将先自动保留为一个备份版本。
          </p>
          <div className="modal-actions">
            <button className="btn" data-dialog-autofocus onClick={() => setRestoring(null)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={working}
              onClick={restore}
            >
              <RotateCcw size={14} strokeWidth={1.75} />
              确认恢复
            </button>
          </div>
        </Modal>
      )}
      {renamingVersion && (
        <Modal title="重命名版本" onClose={() => setRenamingVersion(null)}>
          <p>只修改版本名称，快照内容与时间保持不变。</p>
          <label className="field-label">
            版本名称
            <input
              data-dialog-autofocus
              maxLength={160}
              placeholder="例如：方法章节第一轮修订"
              value={renameLabel}
              onChange={(e) => setRenameLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && renameLabel.trim()) renameVersion(); }}
            />
          </label>
          <div className="modal-actions">
            <button className="btn" onClick={() => setRenamingVersion(null)}>
              取消
            </button>
            <button className="btn primary" onClick={renameVersion} disabled={working || !renameLabel.trim()}>
              {working ? (
                <LoaderCircle className="spin" size={14} strokeWidth={1.75} />
              ) : (
                <PenLine size={14} strokeWidth={1.75} />
              )}
              保存名称
            </button>
          </div>
        </Modal>
      )}
      {previewVersion && (
        <Modal
          title={previewVersion.label}
          wide
          className="history-modal"
          onClose={closeVersionPreview}
        >
          <p>{previewVersion.number ? previewVersion.number + " · " : ""}{formatDate(previewVersion.createdAt)} · 保存前审阅，只读</p>
          {previewVersion.loading ? (
            <div className="history-review-loading" role="status" aria-live="polite">
              <div className="history-review-loading-head">
                <LoaderCircle className="spin" size={16} strokeWidth={1.75} />
                <span>正在读取历史版本快照…</span>
              </div>
              <div className="history-review-skeleton">
                <span /><span /><span /><span />
              </div>
            </div>
          ) : previewVersion.error || !previewVersion.state ? (
            <div className="history-review-error">
              <TriangleAlert size={18} strokeWidth={1.75} />
              <span>{previewVersion.error || "版本读取失败"}</span>
              <button type="button" className="btn" onClick={() => openVersionPreview(previewVersion)}>重试</button>
            </div>
          ) : (
          <VersionReview key={previewVersion.id} state={previewVersion.state} paper={previewVersion.state._manuscript || seed} ctx={versionContext} showComments={prefs.comments} participants={people} workspaceId={workspace.id} userId={user.id} owner={access.owner} canComment={access.canComment} onModelChange={(comment,provider,target:AnnotationModelTarget="creator")=>void (async()=>{
            try{
              if(state!.comments.some(item=>item.id===comment.id && (target === "creator" || item.resolvedAt === comment.resolvedAt))) await doc.immediate({kind:"annotation_model",commentId:comment.id,modelProvider:provider,modelTarget:target,...(target === "completion" ? {baseResolvedAt:comment.resolvedAt} : {})});
              else {
                if(!await doc.settle())throw new Error("请先同步当前修改");
                const response=await fetch(api("/api/annotation-model"),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({versionId:previewVersion.id,commentId:comment.id,modelProvider:provider,modelTarget:target,expectedRevision:doc.currentRevision()})});
                const result=await response.json();if(!response.ok)throw new Error(result.error||"模型名称更新失败");
              }
              setPreviewVersion((current:any)=>{
                if(!current?.state)return current;
                const nextState={...current.state,comments:current.state.comments.map((item:Comment)=>item.id===comment.id?withAnnotationModel(item,target,provider):item)};
                versionCacheRef.current.delete(workspace.id + ":" + current.id);
                return {...current,state:nextState};
              });
              fetch(api("/api/versions?summary=1")).then(r=>r.ok?r.json():null).then(v=>{if(Array.isArray(v))setVersions(v);}).catch(()=>{});
            }catch(cause){setToast((cause as Error).message);}
          })()}/>
          )}
        </Modal>
      )}
      {atom && (
        <Modal title="编辑公式 / LaTeX 对象" onClose={() => setAtom(null)}
          headerActions={<CopyButton text={atom.value} />}>
          <textarea
            className="formula-input"
            spellCheck={false}
            value={atom.value}
            onChange={(e) => setAtom({ ...atom, value: e.target.value })}
          />
          <div
            className="formula-preview"
            dangerouslySetInnerHTML={{
              __html: renderBlock(
                atom.value,
                atom.type,
                ctx,
              ),
            }}
          />
          <div className="modal-actions">
            <button className="btn" onClick={() => setAtom(null)}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => {
                const b = blocks.find((b) => b.id === atom.id)!;
                change(
                  b,
                  atom.lang,
                  state!.blocks[b.id][atom.lang as Lang].replace(
                    atom.raw,
                    atom.value,
                  ),
                );
                setAtom(null);
              }}
            >
              应用修改
            </button>
          </div>
        </Modal>
      )}
      {image && (
        <div className="image-lightbox" onClick={() => setImage("")}>
          <button className="icon-btn" aria-label="关闭图片">
            <X />
          </button>
          <img src={image} alt="论文图片全屏预览" />
        </div>
      )}
      {reference && (
        <Modal
          title={"参考文献 [" + (reference.number ?? "?") + "]"}
          onClose={() => setReference(null)}
        >
          <h3 className="reference-title">{reference.title}</h3>
          <p>{reference.author}</p>
          <p>
            {reference.journal} · {reference.year}
          </p>
          <code>{reference.key}</code>
          {reference.doi && (
            <a
              className="btn"
              target="_blank"
              rel="noreferrer"
              href={"https://doi.org/" + reference.doi}
            >
              查看 DOI <ArrowUpRight size={14} />
            </a>
          )}
        </Modal>
      )}
      {conflict && (
        <Modal title="保留两份修改，合并后继续。" wide>
          <p>{conflict.sourceKey ? "源码草稿已在另一处更新。" : conflict.commentId ? "批注的内容、状态或处理结果已在另一处更新。" : "同一段文字已在另一处更新。"}你的输入仍保留在本浏览器中。</p>
          <div className="conflict-columns">
            <div>
              <div className="source-preview-heading">
                <h4>服务器最新内容</h4>
                <CopyButton text={conflict.current || ""} label="复制服务器内容" />
              </div>
              <pre>{conflict.current}</pre>
            </div>
            <div>
              <div className="source-preview-heading">
                <h4>你的草稿</h4>
                <CopyButton text={conflict.draft || ""} label="复制草稿内容" />
              </div>
              <pre>{conflict.draft}</pre>
            </div>
          </div>
          <div className="modal-actions">
            <button
              className="btn"
              onClick={() => {
                download("conflicting-draft.txt", conflict.draft || "");
                doc.resolveConflict(false);
              }}
            >
              下载草稿并采用服务器
            </button>
            <button
              className="btn primary"
              disabled={conflict.canOverwrite === false}
              onClick={() => doc.resolveConflict(true)}
            >
              以我的草稿更新服务器
            </button>
          </div>
        </Modal>
      )}
      {importFile && (
        <Modal
          title="导入 LaTeX 论文"
          onClose={() => {
            if (!working) setImportFile(null);
          }}
        >
          <p>
            将从 {importFile.name}{" "}
            读取原文标题、作者、摘要和目录。
            {hasPaper && "当前工作稿会先保留为可恢复的版本。"}
          </p>
          <p>本地子文件会合并到英文主稿。{access.canUseAgent && "新论文的中文对照可由 Agent 翻译。"}</p>
          {importCandidates.length > 0 && (
            <label className="field-label">
              主文件
              <span className="select-shell">
                <select
                  value={importMain}
                  onChange={(event) => setImportMain(event.target.value)}
                >
                  <option value="">选择主文件</option>
                  {importCandidates.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
                <ChevronDown size={14} strokeWidth={1.75} className="select-chevron" aria-hidden="true" />
              </span>
            </label>
          )}
          {importError && <p className="account-error">{importError}</p>}
          <div className="modal-actions">
            <button
              className="btn"
              disabled={working}
              onClick={() => setImportFile(null)}
            >
              取消
            </button>
            <button
              className="btn primary"
              disabled={working}
              onClick={async () => {
                setWorking(true);
                setImportError("");
                try {
                  if (!(await doc.flush()))
                    throw new Error("请先等待当前文稿同步完成");
                  const fresh = await fetch(api("/api/state")).then((response) =>
                    response.json(),
                  );
                  const form = new FormData();
                  form.set("file", importFile);
                  form.set("workspaceId", workspace.id);
                  form.set("revision", String(fresh.revision));
                  if (importMain) form.set("mainFile", importMain);
                  const response = await fetch(api("/api/import"), {
                    method: "POST",
                    body: form,
                  });
                  const value = await response.json();
                  if (!response.ok) {
                    if (value.candidates) setImportCandidates(value.candidates);
                    throw new Error(value.error);
                  }
                  await doc.refresh();
                  setPrefs((previous) => ({
                    ...previous,
                    chapter: "abstract",
                  }));
                  setSearchQuery("");
                  setImportFile(null);
                  setToast(hasPaper ? "论文已导入，原稿已保留为历史版本" : "论文已导入当前工作区");
                } catch (cause) {
                  setImportError((cause as Error).message);
                } finally {
                  setWorking(false);
                  if (importInput.current) importInput.current.value = "";
                }
              }}
            >
              {working ? (
                <LoaderCircle className="spin" size={14} />
              ) : (
                <FileUp size={14} />
              )}
              导入论文
            </button>
          </div>
        </Modal>
      )}
      <ChangeTooltip key={visibilityKey} workspaceId={workspace.id} participants={people}/>
      {access.canUseAgent && <AgentPanel key={visibilityKey} workspaceId={workspace.id} userId={user.id} flush={doc.settle} onUpdated={doc.refresh} />}
      {toast && (
        <div className="toast" key={toast} role="status">
          <Check size={15} strokeWidth={1.85} />
          {toast}
        </div>
      )}
    </div>
  );
}
