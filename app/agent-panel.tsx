"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import McpSettings from "./mcp-settings";
import AgentMarkdown from "./agent-markdown";
import AgentTimeline, { formatToolName, groupAgentMessages } from "./agent-timeline";
import AgentBot from "./agent-bot";
import { agentBotState, botStateLabels, latestReply, latestTurnTool, unreadSessionIds } from "../lib/agent-bot";
import { DEFAULT_WORKSPACE, workspacePath } from "../lib/workspaces";
import {
  MessageCircle,
  Plus,
  History,
  MessagesSquare,
  Minimize2,
  Settings2,
  ArrowUp,
  Square,
  ChevronDown,
  Check,
  CircleAlert,
  LoaderCircle,
  ArrowDownRight,
  ArrowLeft,
  ExternalLink,
  FileUp,
  Paperclip,
  FileText,
  Pencil,
  Trash2,
  X,
} from "lucide-react";

async function sendRequest(path: string, body?: any) {
  const response = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error || "请求失败"), { status: response.status });
  return value;
}

export default function AgentPanel({
  workspaceId,
  userId,
  flush,
  onUpdated,
}: {
  workspaceId: string;
  userId: string;
  flush: () => Promise<boolean>;
  onUpdated: () => Promise<void>;
}) {
  const cachePrefix = userId === "1"
    ? workspaceId === DEFAULT_WORKSPACE ? "manuscript-agent-" : "gaojian-agent-" + workspaceId + "-"
    : "gaojian-agent-user-" + userId + "-" + workspaceId + "-";
  const request = (path: string, body?: any) => sendRequest(workspacePath(path, workspaceId), body);
  const [open, setOpen] = useState(false);
  const [launcherFocusRestored, setLauncherFocusRestored] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"model" | "mcp">("model");
  const [view, setView] = useState<"chat" | "settings">("chat");
  const [sessionId, setSessionId] = useState("");
  const [sessionList, setSessionList] = useState<any[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [sessionTitle, setSessionTitle] = useState("新的会话");
  const [showSessions, setShowSessions] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [text, setText] = useState("");
  const [running, setRunning] = useState(false);
  const [sending, setSending] = useState(false);
  const [phase, setPhase] = useState("idle");
  const [reconnecting, setReconnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [config, setConfig] = useState<any>(null);
  const [models, setModels] = useState<any[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [savedModels, setSavedModels] = useState<string[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  const [newModel, setNewModel] = useState("");
  const [renaming, setRenaming] = useState<any>(null);
  const [deletedSession, setDeletedSession] = useState<any>(null);
  const [attachments, setAttachments] = useState<any[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [authUrl, setAuthUrl] = useState("");
  const [seenReplies, setSeenReplies] = useState<Record<string, string>>({});
  const [receiptsReady, setReceiptsReady] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const receipts = useRef({ ready: false, values: {} as Record<string, string> });
  const full = open && (conversationOpen || view === "settings" || showSessions);
  const messages = useRef<HTMLDivElement>(null);
  const followMessages = useRef(true);
  const selectedSession = useRef("");
  const refreshSequence = useRef(0);
  const streamRevision = useRef(0);
  const streamLive = useRef(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const credentialFile = useRef<HTMLInputElement>(null);
  const attachmentFile = useRef<HTMLInputElement>(null);
  const mutatingDraft = useRef(false);
  const changingModel = useRef(false);
  const dragDepth = useRef(0);

  function focusComposer() {
    if (!open || view !== "chat" || showSessions) return;
    const active = document.activeElement;
    if (active === document.body || active === launcher.current || (active instanceof HTMLButtonElement && active.closest(".agent-widget"))) {
      input.current?.focus({ preventScroll: true });
    }
  }

  function rememberReplies(values: Record<string, string>) {
    receipts.current = { ready: true, values };
    setSeenReplies(values);
    setReceiptsReady(true);
    try { localStorage.setItem(cachePrefix + "seen-replies", JSON.stringify(values)); } catch { /* The current tab still keeps its read state. */ }
  }

  function receiveSessions(list: any[]) {
    setSessionList(list);
    if (!receipts.current.ready) {
      // The first upgrade establishes a baseline for old conversations. Future
      // completed replies are unread until their actual conversation is viewed.
      rememberReplies(Object.fromEntries(list.map(item => [item.id, item.latest_reply_id || ""])));
    }
  }

  useEffect(() => {
    try {
      const raw = localStorage.getItem(cachePrefix + "seen-replies");
      const values = raw ? JSON.parse(raw) : null;
      if (values && !Array.isArray(values) && typeof values === "object" && Object.values(values).every(value => typeof value === "string")) {
        receipts.current = { ready: true, values }; setSeenReplies(values); setReceiptsReady(true);
      }
    } catch { /* A missing or damaged receipt is rebuilt from the first list. */ }
    const saved = localStorage.getItem(cachePrefix + "session") || "";
    selectedSession.current = saved;
    setSessionId(saved);
    setText(
      localStorage.getItem(cachePrefix + "draft-" + (saved || "new")) || "",
    );
    if (new URLSearchParams(location.search).has("agent")) {
      setOpen(true);
      setView("settings");
    }
  }, [cachePrefix]);

  useEffect(() => {
    let alive = true, loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      try { const value = await request("/api/agent/chat"); if (alive) { receiveSessions(value.sessions); setSessionsLoaded(true); } }
      catch { /* Foreground requests show connection errors. */ }
      finally { loading = false; }
    };
    const visible = () => { setPageVisible(document.visibilityState === "visible"); if (document.visibilityState === "visible") void load(); };
    const storage = (event: StorageEvent) => {
      if (event.key !== cachePrefix + "seen-replies" || !event.newValue) return;
      try {
        const values = JSON.parse(event.newValue);
        if (values && !Array.isArray(values) && typeof values === "object" && Object.values(values).every(value => typeof value === "string")) {
          receipts.current = { ready: true, values }; setSeenReplies(values); setReceiptsReady(true);
        }
      } catch { /* Ignore malformed values from another tab. */ }
    };
    visible();
    const timer = setInterval(load, 5000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", load);
    window.addEventListener("storage", storage);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", load); window.removeEventListener("storage", storage); };
  }, [cachePrefix]);

  async function refresh(id = sessionId) {
    const sequence = ++refreshSequence.current;
    const revision = streamRevision.current;
    let value;
    try { value = await request("/api/agent/chat" + (id ? "?id=" + encodeURIComponent(id) : "")); }
    catch (cause: any) {
      if (cause.status === 404 && id === selectedSession.current) { selectSession(""); return; }
      throw cause;
    }
    if (sequence !== refreshSequence.current || id !== selectedSession.current) return;
    receiveSessions(value.sessions);
    setSessionsLoaded(true);
    if (value.session && revision === streamRevision.current) {
      setItems(value.messages);
      setRunning(!!value.session.run_id);
      setPhase(value.session.run_id ? value.activity?.phase || "waiting" : "idle");
      setSessionTitle(value.session.title);
      if (!changingModel.current) setSelectedModel(value.session.model || "");
      if (!mutatingDraft.current) setAttachments(value.attachments || []);
    }
  }

  const watchConversation = Boolean(sessionId) || open || running;
  useEffect(() => {
    if (!watchConversation) return;
    let alive = true;
    const poll = () => {
      if (alive && !streamLive.current) refresh().catch((cause) => { if (alive) setError(cause.message); });
    };
    void refresh().catch((cause) => { if (alive) setError(cause.message); });
    const timer = setInterval(poll, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [watchConversation, sessionId]);

  useEffect(() => {
    if (!watchConversation || !sessionId) return;
    const id = sessionId;
    let alive = true;
    streamLive.current = false;
    setReconnecting(false);
    const stream = new EventSource(workspacePath("/api/agent/events?id=" + encodeURIComponent(id), workspaceId));
    const current = () => alive && selectedSession.current === id;
    const applySession = (value: any) => {
      if (value.deleted_at) { selectSession(""); return; }
      setSessionTitle(value.title);
      setRunning(!!value.run_id);
      if (!value.run_id) setPhase("idle");
      if (!changingModel.current) setSelectedModel(value.model || "");
      setSessionList(list => [{ ...list.find(item => item.id === id), ...value }, ...list.filter(item => item.id !== id)].sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
    };
    stream.onopen = () => { if (current()) { streamLive.current = true; setReconnecting(false); } };
    stream.onmessage = (event) => {
      if (!current()) return;
      const value = JSON.parse(event.data);
      streamRevision.current++;
      if (value.type === "snapshot") {
        setItems(value.messages);
        applySession(value.session);
        setPhase(value.session.run_id ? value.activity?.phase || "waiting" : "idle");
      } else if (value.type === "message") {
        setItems(list => {
          const index = list.findIndex(item => item.id === value.message.id);
          if (index < 0) return [...list, value.message];
          const next = [...list]; next[index] = value.message; return next;
        });
      } else if (value.type === "session") applySession(value.session);
      else if (value.type === "activity") {
        setPhase(value.activity.phase);
        setRunning(!!value.activity.runId);
      }
    };
    stream.onerror = () => {
      if (current()) { streamLive.current = false; setReconnecting(true); setPhase("waiting"); }
    };
    return () => { alive = false; stream.close(); streamLive.current = false; };
  }, [watchConversation, sessionId, workspaceId]);

  useEffect(() => {
    if (full && view === "chat" && !showSessions && followMessages.current) {
      messages.current?.scrollTo({ top: messages.current.scrollHeight, behavior: "instant" });
    }
  }, [full, view, showSessions, items, phase]);
  useEffect(() => {
    if (!open || view !== "chat" || showSessions) return;
    // The first visible frame can still be inside the opening transition.
    // Retry after expansion without taking focus from another field or the page.
    const frame = requestAnimationFrame(focusComposer);
    const timer = setTimeout(focusComposer, 420);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [open, view, sessionId, showSessions, full]);
  useEffect(() => {
    const node = input.current;
    if (!node || !open || view !== "chat") return;
    const resize = () => {
      node.style.height = "0px";
      node.style.height = Math.min(node.scrollHeight, full ? 160 : 96) + "px";
    };
    resize();
    // Width changes during expansion and responsive layout can change wrapping.
    let width = node.clientWidth, frame = 0;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(node);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [text, open, view, full]);
  useEffect(() => {
    if (!open) return;
    request("/api/agent/settings")
      .then((value) => {
        setConfig({ ...value, apiKey: "", clientSecret: "", proxyUrl: "" });
        setSavedModels(value.models || []); setDefaultModel(value.model || "");
      })
      .catch((cause) => setError(cause.message));
  }, [open, view]);
  useEffect(() => {
    if (!authUrl) return;
    const timer = setInterval(
      () =>
        request("/api/agent/settings")
          .then((value) => {
            if (value.account) {
              setConfig({
                ...value,
                apiKey: "",
                clientSecret: "",
                proxyUrl: "",
              });
              setAuthUrl("");
              setNotice("ChatGPT 官方授权已连接");
            }
          })
          .catch(() => {}),
      3000,
    );
    return () => clearInterval(timer);
  }, [authUrl]);

  function selectSession(id: string) {
    refreshSequence.current++;
    selectedSession.current = id;
    followMessages.current = true;
    setAtBottom(true);
    setSessionId(id);
    setItems([]);
    setShowSessions(false);
    setError("");
    setRunning(false);
    setPhase("idle");
    setReconnecting(false);
    setAttachments([]);
    setRenaming(null);
    setSelectedModel(sessionList.find((item) => item.id === id)?.model || "");
    setSessionTitle(sessionList.find((item) => item.id === id)?.title || "新会话");
    setText(localStorage.getItem(cachePrefix + "draft-" + (id || "new")) || "");
    localStorage.setItem(cachePrefix + "session", id);
  }

  async function newSession() {
    if (busy || uploading) return;
    setBusy(true);
    try {
      const value = await request("/api/agent/chat", { operation: "new", model: selectedModel || defaultModel });
      selectSession(value.id);
      setSessionTitle("新的会话");
      setView("chat");
      input.current?.focus();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if ((!text.trim() && !attachments.length) || busy || running || uploading) return;
    setBusy(true);
    setSending(true);
    setError("");
    try {
      if (!(await flush())) throw new Error("请等待正文同步完成后再发送");
      let id = sessionId;
      if (!id) {
        id = (await request("/api/agent/chat", { operation: "new", model: selectedModel || defaultModel })).id;
        localStorage.setItem(cachePrefix + "draft-" + id, text);
        selectSession(id);
      }
      await request("/api/agent/chat", {
        operation: "send",
        sessionId: id,
        text,
        model: selectedModel || defaultModel,
        attachmentIds: attachments.map((file) => file.id),
      });
      followMessages.current = true;
      setText("");
      setAttachments([]);
      localStorage.removeItem(cachePrefix + "draft-" + id);
      localStorage.removeItem(cachePrefix + "draft-new");
      await refresh(id);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      setSending(false);
    }
  }

  async function saveConfig() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const fields = [
        "provider",
        "baseUrl",
        "protocol",
        "model",
        "models",
        "titleModel",
        "oauthMode",
        "clientId",
        "clientSecret",
        "redirectUri",
        "apiKey",
        "proxyUrl",
        "instructions",
      ];
      const value = await request(
        "/api/agent/settings",
        Object.fromEntries(fields.map((name) => [name, config[name]])),
      );
      setConfig({
        ...value,
        systemPrompt: config.systemPrompt,
        apiKey: "",
        clientSecret: "",
        proxyUrl: "",
      });
      setSavedModels(value.models || []); setDefaultModel(value.model || "");
      setNotice("连接配置已保存");
      return true;
    } catch (cause) {
      setError((cause as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function loadModels() {
    setBusy(true);
    setError("");
    try {
      if (!(await saveConfig())) return;
      setBusy(true);
      const value = await request("/api/agent/settings?models=1");
      setModels(value.models);
      setNotice("已读取 " + value.models.length + " 个可用模型");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function connectOAuth() {
    setBusy(true);
    setError("");
    const popup = window.open("about:blank", "_blank");
    try {
      if (!(await saveConfig())) {
        popup?.close();
        return;
      }
      setBusy(true);
      const value = await request("/api/agent/settings", {
        operation: "oauth-start",
      });
      setAuthUrl(value.url);
      if (popup) popup.location.href = value.url;
    } catch (cause) {
      popup?.close();
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function importCredential(file?: File) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      if (file.size > 65536) throw new Error("授权文件过大");
      const value = await request("/api/agent/settings", {
        operation: "oauth-import",
        credential: JSON.parse(await file.text()),
      });
      setConfig({
        ...value,
        systemPrompt: config.systemPrompt,
        apiKey: "",
        clientSecret: "",
        proxyUrl: "",
      });
      setNotice("已验证并导入官方授权");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      if (credentialFile.current) credentialFile.current.value = "";
    }
  }

  function update(name: string, value: string) {
    setConfig((previous: any) => ({ ...previous, [name]: value }));
  }

  async function changeModel(model: string) {
    const previous = selectedModel;
    changingModel.current = true;
    setSelectedModel(model); setError("");
    try { if (sessionId) await request("/api/agent/chat", { operation: "model", sessionId, model }); }
    catch (cause) { setSelectedModel(previous); setError((cause as Error).message); }
    finally { changingModel.current = false; }
  }

  function addModel() {
    const id = newModel.trim();
    if (!id) return;
    if (id.length > 200 || /[\r\n]/.test(id)) { setError("模型名称需为 1–200 个字符"); return; }
    setConfig((previous: any) => ({ ...previous, models: [...new Set([...(previous.models || []), id])] }));
    setNewModel("");
  }

  async function renameSession() {
    if (!renaming?.title.trim() || busy) return;
    setBusy(true); setError("");
    try {
      await request("/api/agent/chat", { operation: "rename", sessionId: renaming.id, title: renaming.title, baseTitle: renaming.baseTitle });
      setRenaming(null); await refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  async function deleteSession(item: any) {
    setBusy(true); setError("");
    try {
      await request("/api/agent/chat", { operation: "delete", sessionId: item.id });
      setDeletedSession(item);
      if (item.id === sessionId) { selectSession(""); setShowSessions(true); await refresh(""); }
      else await refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  async function undoDelete() {
    setBusy(true); setError("");
    try {
      await request("/api/agent/chat", { operation: "restore", sessionId: deletedSession.id });
      setDeletedSession(null); await refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  const attachmentUrl = (file: any, preview = false) => workspacePath("/api/agent/attachments?id=" + encodeURIComponent(file.id) + (preview ? "&preview=1" : ""), workspaceId);

  async function uploadFiles(files: File[]) {
    if (!files.length || uploading || busy || running) return;
    setUploading(true); mutatingDraft.current = true; setError("");
    try {
      if (files.length + attachments.length > 8) throw new Error("每条消息最多 8 个附件");
      if (files.some(file => !file.size || file.size > 20 * 1024 * 1024)) throw new Error("每个附件需为 1 字节至 20 MB");
      let id = selectedSession.current;
      if (!id) {
        id = (await request("/api/agent/chat", { operation: "new", model: selectedModel || defaultModel })).id;
        localStorage.setItem(cachePrefix + "draft-" + id, text);
        selectSession(id);
      }
      for (const file of files) {
        const data = new FormData(); data.set("sessionId", id); data.set("file", file);
        const response = await fetch(workspacePath("/api/agent/attachments", workspaceId), { method: "POST", body: data });
        const value = await response.json();
        if (!response.ok) throw new Error(value.error || "附件上传失败");
        if (selectedSession.current === id) setAttachments(previous => [...previous, value.attachment]);
      }
    } catch (cause) { setError((cause as Error).message); }
    finally {
      mutatingDraft.current = false; setUploading(false);
      if (attachmentFile.current) attachmentFile.current.value = "";
      await refresh(selectedSession.current).catch(cause => setError(cause.message));
      input.current?.focus({ preventScroll: true });
    }
  }

  async function removeAttachment(id: string) {
    if (uploading || busy) return;
    setUploading(true); mutatingDraft.current = true;
    try {
      const response = await fetch(workspacePath("/api/agent/attachments", workspaceId), { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || "附件移除失败");
      setAttachments(previous => previous.filter(file => file.id !== id));
    } catch (cause) { setError((cause as Error).message); }
    finally { mutatingDraft.current = false; setUploading(false); }
  }

  function collapse() {
    if (full) { setConversationOpen(false); setShowSessions(false); setView("chat"); return; }
    setLauncherFocusRestored(true);
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }));
  }

  function toggleConversation() {
    const expand = !(full && view === "chat" && !showSessions);
    setView("chat"); setShowSessions(false); setConversationOpen(expand); setOpen(true);
    if (expand) { followMessages.current = true; setAtBottom(true); }
  }

  const reply = useMemo(() => latestReply(items), [items]);
  const replyId = reply?.id || "";
  const unreadIds = receiptsReady ? unreadSessionIds(sessionList, seenReplies, { id: sessionId, replyId, running }) : [];
  const botState = agentBotState({ items, running, sending, phase, unread: unreadIds.length > 0 });
  useEffect(() => {
    if (full && view === "chat" && !showSessions && pageVisible && atBottom && !running && replyId && sessionId && receiptsReady && receipts.current.values[sessionId] !== replyId) {
      rememberReplies({ ...receipts.current.values, [sessionId]: replyId });
    }
  }, [full, view, showSessions, pageVisible, atBottom, running, replyId, sessionId, receiptsReady]);

  const transcript = useMemo(() => groupAgentMessages(items), [items]);
  const lastTool = running ? latestTurnTool(items) : undefined;
  const toolRunning = lastTool?.status === "running";
  const toolFailed = lastTool?.status === "error";
  const replySummary = !lastTool && receiptsReady && seenReplies[sessionId] !== replyId ? reply?.replySummary : "";
  const toolLabel = lastTool ? formatToolName(lastTool.name) : "";
  const composerStatus = toolLabel
    ? (toolRunning ? "正在调用 " + toolLabel : toolLabel + (toolFailed ? " · 执行失败" : " · 已完成"))
    : replySummary;
  const ComposerStatusIcon = replySummary ? MessageCircle : toolRunning ? LoaderCircle : toolFailed ? CircleAlert : Check;
  const expanded = full;
  const availableModels = [...new Set([selectedModel, defaultModel, ...savedModels].filter(Boolean))];
  const waiting = busy || uploading;

  return (
    <div className="agent-widget" data-open={open} data-full={full} data-compact={open && !full} data-bot-state={botState}
      onTransitionEnd={event => { if (event.target === event.currentTarget && event.propertyName === "width") focusComposer(); }}>
      <button
        ref={launcher}
        className="agent-launcher"
        data-focus-restored={launcherFocusRestored}
        onBlur={() => setLauncherFocusRestored(false)}
        title={botStateLabels[botState] + " · " + (open ? "收起快捷输入" : "打开论文 Agent")}
        aria-label={open ? "收起快捷输入" : "打开论文 Agent"}
        aria-expanded={open}
        aria-controls="agent-panel"
        aria-hidden={full}
        tabIndex={full ? -1 : 0}
        onClick={() => { setView("chat"); setShowSessions(false); setConversationOpen(false); setOpen(value => !value); }}
      >
        <AgentBot state={botState} paused={full} seed={"paper-bot-" + workspaceId} />
      </button>
      <section
        id="agent-panel"
        className={"agent-panel" + (dragging ? " is-dragging" : "")}
        role="dialog"
        aria-label="论文 Agent"
        aria-hidden={!open}
        inert={!open}
        onDragEnter={(event) => {
          if (view !== "chat" || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault(); dragDepth.current++; setDragging(true);
        }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDragLeave={() => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
        onDrop={(event) => {
          dragDepth.current = 0; setDragging(false);
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          if (view === "chat") void uploadFiles(Array.from(event.dataTransfer.files));
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (showSessions) setShowSessions(false);
          else if (view === "settings") setView("chat");
          else collapse();
        }}
      >
        <div className="agent-panel-content">
          {dragging && <div className="agent-drop-hint"><Paperclip size={22} />松开添加附件</div>}
          <div className="agent-surface">
            <div className="agent-tray" data-expanded={expanded} aria-hidden={!expanded} inert={!expanded}>
              <div className="agent-tray-clip">
                <header className="agent-header">
                  <span>{view === "settings" ? "Agent 设置" : showSessions ? "最近会话" : sessionTitle}</span>
                  <div className="agent-header-actions">
                  {view === "chat" && <button className="icon-btn" title="会话记录" aria-label="会话记录" aria-expanded={showSessions} disabled={waiting} onClick={() => setShowSessions(value => !value)}><History size={16} />{unreadIds.length > 0 && <span className="agent-unread-badge">{unreadIds.length}</span>}</button>}
                  {view === "settings" || showSessions ? (
                    <button
                      className="icon-btn"
                      title="返回对话"
                      aria-label="返回对话"
                      onClick={() => { setView("chat"); setShowSessions(false); }}
                    ><ArrowLeft size={16} /></button>
                  ) : null}
                  <button className="icon-btn" title="收起会话" aria-label="收起会话" onClick={() => { setView("chat"); setShowSessions(false); setConversationOpen(false); }}><Minimize2 size={16} /></button>
                  </div>
                </header>
                {view === "settings" ? config ? (
            <div className="agent-settings">
              <div className="agent-settings-tabs" role="tablist" aria-label="Agent 设置分类">
                <button role="tab" aria-selected={settingsTab === "model"} onClick={() => setSettingsTab("model")}>模型连接</button>
                <button role="tab" aria-selected={settingsTab === "mcp"} onClick={() => setSettingsTab("mcp")}>MCP 服务</button>
              </div>
              {settingsTab === "mcp" ? <McpSettings workspaceId={workspaceId} /> : <>
              <div className="agent-provider-tabs">
                <button
                  className={config.provider === "api" ? "active" : ""}
                  onClick={() => update("provider", "api")}
                >
                  兼容 API
                </button>
                <button
                  className={config.provider === "chatgpt" ? "active" : ""}
                  onClick={() => update("provider", "chatgpt")}
                >
                  ChatGPT 官方账号
                </button>
              </div>
              {config.provider === "api" ? (
                <>
                  <label className="field-label">
                    基础地址
                    <input
                      value={config.baseUrl}
                      placeholder="https://api.openai.com/v1"
                      onChange={(event) =>
                        update("baseUrl", event.target.value)
                      }
                    />
                  </label>
                  <label className="field-label">
                    接口协议
                    <span className="select-shell">
                      <select
                        value={config.protocol}
                        onChange={(event) =>
                          update("protocol", event.target.value)
                        }
                      >
                        <option value="responses">Responses</option>
                        <option value="chat-completions">Chat Completions</option>
                      </select>
                      <ChevronDown size={14} strokeWidth={1.75} className="select-chevron" aria-hidden="true" />
                    </span>
                  </label>
                  <label className="field-label">
                    API Key
                    <input
                      type="password"
                      autoComplete="off"
                      value={config.apiKey}
                      placeholder={
                        config.hasApiKey
                          ? "已保存，留空保留当前密钥"
                          : "填写此端点的 API Key"
                      }
                      onChange={(event) => update("apiKey", event.target.value)}
                    />
                  </label>
                  <p className="agent-hint">
                    密钥加密保存在服务器，所有模型请求由服务器发起。
                  </p>
                </>
              ) : (
                <>
                  <label className="field-label">
                    官方授权方式
                    <span className="select-shell">
                      <select
                        value={config.oauthMode}
                        onChange={(event) =>
                          update("oauthMode", event.target.value)
                        }
                      >
                        <option value="registered">已注册的第三方应用</option>
                        <option value="opensource">官方开源应用授权</option>
                      </select>
                      <ChevronDown size={14} strokeWidth={1.75} className="select-chevron" aria-hidden="true" />
                    </span>
                  </label>
                  {config.oauthMode === "registered" ? (
                    <>
                      <label className="field-label">
                        OAuth Client ID
                        <input
                          value={config.clientId}
                          placeholder="填写 OpenAI 签发的客户端 ID"
                          onChange={(event) =>
                            update("clientId", event.target.value)
                          }
                        />
                      </label>
                      <label className="field-label">
                        Client Secret（如已签发）
                        <input
                          type="password"
                          autoComplete="off"
                          value={config.clientSecret}
                          placeholder={
                            config.hasClientSecret
                              ? "已保存，留空保留"
                              : "公开客户端可留空"
                          }
                          onChange={(event) =>
                            update("clientSecret", event.target.value)
                          }
                        />
                      </label>
                      <label className="field-label">
                        已注册的回调地址
                        <input
                          value={config.redirectUri}
                          placeholder={
                            typeof location !== "undefined"
                              ? location.origin + "/api/agent/oauth/callback"
                              : ""
                          }
                          onChange={(event) =>
                            update("redirectUri", event.target.value)
                          }
                        />
                      </label>
                      <p className="agent-hint">
                        需使用获批客户端，并在官方授权页允许 ChatGPT
                        额度使用权限。
                      </p>
                    </>
                  ) : (
                    <details className="agent-authorization-help" open>
                      <summary>服务器上的官方授权</summary>
                      <p>
                        官方开源授权使用本机回调。登录前，可通过 SSH 将本机 1455
                        端口转发到此服务器的 1455 端口。
                      </p>
                      <code>ssh -L 1455:127.0.0.1:1455 shanghai</code>
                      <p>
                        也可按官方自托管流程导入已有授权文件。服务器会校验身份签名和额度权限。
                      </p>
                      <a
                        href="https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms"
                        target="_blank"
                        rel="noreferrer"
                      >
                        官方服务器授权说明 <ExternalLink size={12} />
                      </a>
                    </details>
                  )}
                  {config.account && (
                    <div className="agent-connected">
                      <Check size={15} />
                      <span>
                        {config.account.email || "官方账号已连接"}
                        <small>
                          {config.account.planEnabled
                            ? "已授予 ChatGPT 额度使用权限"
                            : "缺少额度权限"}
                        </small>
                      </span>
                      <button
                        onClick={() =>
                          request("/api/agent/settings", {
                            operation: "oauth-disconnect",
                          })
                            .then((value) =>
                              setConfig({
                                ...value,
                                systemPrompt: config.systemPrompt,
                                apiKey: "",
                                clientSecret: "",
                                proxyUrl: "",
                              }),
                            )
                            .catch((cause) => setError(cause.message))
                        }
                      >
                        断开
                      </button>
                    </div>
                  )}
                  <div className="agent-oauth-actions">
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={connectOAuth}
                    >
                      <ExternalLink size={14} />
                      Continue with ChatGPT
                    </button>
                    <button
                      className="btn quiet"
                      disabled={busy}
                      onClick={() => credentialFile.current?.click()}
                    >
                      <FileUp size={14} />
                      导入授权文件
                    </button>
                    <input
                      ref={credentialFile}
                      hidden
                      type="file"
                      accept="application/json,.json"
                      onChange={(event) =>
                        importCredential(event.target.files?.[0])
                      }
                    />
                  </div>
                  {authUrl && (
                    <a
                      className="agent-auth-link"
                      href={authUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      打开官方授权页 <ExternalLink size={13} />
                    </a>
                  )}
                </>
              )}
              <label className="field-label">
                HTTP(S) 出站代理（可选）
                <input
                  aria-label="HTTP(S) 出站代理"
                  type="password"
                  autoComplete="off"
                  value={config.proxyUrl}
                  placeholder={
                    config.hasProxy
                      ? "已配置，留空保留"
                      : "http://proxy-host:port"
                  }
                  onChange={(event) => update("proxyUrl", event.target.value)}
                />
              </label>
              <p className="agent-hint">
                模型和官方授权请求使用此代理。
                {config.proxySource === "custom" && (
                  <button
                    onClick={() =>
                      request("/api/agent/settings", { clearProxy: true })
                        .then((value) => {
                          setConfig((previous: any) => ({
                            ...previous,
                            hasProxy: value.hasProxy,
                            proxySource: value.proxySource,
                            proxyUrl: "",
                          }));
                          setNotice("出站代理已移除");
                        })
                        .catch((cause) => setError(cause.message))
                    }
                  >
                    移除代理
                  </button>
                )}
              </p>
              <label className="field-label">
                默认模型
                <div className="agent-model-field">
                  <input
                    aria-label="模型名称"
                    list="agent-models"
                    value={config.model}
                    placeholder="选择或填写支持工具调用的模型"
                    onChange={(event) => update("model", event.target.value)}
                  />
                  <button className="btn" disabled={busy} onClick={loadModels}>
                    读取模型
                  </button>
                </div>
                <datalist id="agent-models">
                  {models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </datalist>
              </label>
              <div className="agent-model-library">
                <label className="field-label">
                  可选模型
                  <div className="agent-model-field">
                    <input aria-label="添加模型名称" list="agent-models" value={newModel} placeholder="输入模型 ID" onChange={event => setNewModel(event.target.value)}
                      onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); addModel(); } }} />
                    <button className="icon-btn" type="button" aria-label="添加模型" title="添加模型" disabled={!newModel.trim()} onClick={addModel}><Plus size={17} /></button>
                  </div>
                </label>
                <div className="agent-model-tags">
                  {(config.models || []).map((id: string) => <span key={id} title={id}>{id}<button aria-label={"移除模型 " + id} title="移除模型" disabled={id === config.model}
                    onClick={() => setConfig((previous: any) => ({ ...previous, models: previous.models.filter((model: string) => model !== id) }))}><X size={12} /></button></span>)}
                </div>
              </div>
              <label className="field-label">
                标题生成模型
                <input aria-label="标题生成模型" list="agent-models" value={config.titleModel || ""} placeholder="留空使用当前对话模型" onChange={event => update("titleModel", event.target.value)} />
              </label>
              <details className="agent-rules">
                <summary>Agent 工作规则与偏好</summary>
                <pre>{config.systemPrompt}</pre>
                <label className="field-label">
                  你的附加偏好
                  <textarea
                    value={config.instructions}
                    placeholder="例如，保持期刊学术语气，修改后同步中文对照。"
                    onChange={(event) =>
                      update("instructions", event.target.value)
                    }
                  />
                </label>
              </details>
              {error && (
                <p className="agent-error" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className="agent-notice" role="status">
                  <Check size={13} />
                  {notice}
                </p>
              )}
              <button
                className="btn primary agent-save"
                disabled={busy}
                onClick={saveConfig}
              >
                {busy ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <Check size={14} />
                )}
                保存连接配置
              </button>
              </>}
            </div>
                ) : (
                  <div className="agent-wait" role="status" aria-label="正在读取模型设置">
                    <LoaderCircle className="spin" size={20} />
                    {error && <p className="agent-error" role="alert">{error}</p>}
                  </div>
                ) : showSessions ? (
                  <div className="agent-sessions" aria-label="最近会话">
                    {!sessionsLoaded ? <div className="agent-running" role="status"><LoaderCircle className="spin" size={13} />正在读取…</div> : sessionList.length ? sessionList.map((item) => (
                      <div className={"agent-session-row" + (item.id === sessionId ? " active" : "")} key={item.id}>
                        {renaming?.id === item.id ? <div className="agent-session-rename">
                          <input autoFocus aria-label="会话名称" maxLength={120} value={renaming.title} onChange={event => setRenaming({ ...renaming, title: event.target.value })}
                            onKeyDown={event => {
                              if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void renameSession(); }
                              if (event.key === "Escape") { event.stopPropagation(); setRenaming(null); }
                            }} />
                          <button className="icon-btn" title="确认名称" aria-label="确认名称" disabled={waiting || !renaming.title.trim()} onClick={renameSession}><Check size={15} /></button>
                          <button className="icon-btn" title="取消重命名" aria-label="取消重命名" onClick={() => setRenaming(null)}><X size={15} /></button>
                        </div> : <>
                          <button className="agent-session-select" aria-current={item.id === sessionId ? "true" : undefined} disabled={waiting} onClick={() => { selectSession(item.id); setConversationOpen(true); }}>
                            <MessageCircle size={15} strokeWidth={1.5} />{unreadIds.includes(item.id) && <i className="agent-session-unread" aria-label="未读回复" />}<span>{item.title}</span>
                            {item.run_id ? <LoaderCircle className="spin" size={13} /> : <small>{new Date(item.updated_at).toLocaleDateString("zh-CN", { month: "short", day: "numeric" })}</small>}
                          </button>
                          <div className="agent-session-tools">
                            <button className="icon-btn" title="重命名" aria-label={"重命名 " + item.title} disabled={waiting} onClick={() => setRenaming({ id: item.id, title: item.title, baseTitle: item.title })}><Pencil size={14} /></button>
                            <button className="icon-btn" title={item.run_id ? "停止任务后可删除" : "删除会话"} aria-label={"删除 " + item.title} disabled={waiting || !!item.run_id} onClick={() => deleteSession(item)}><Trash2 size={14} /></button>
                          </div>
                        </>}
                      </div>
                    )) : <p>暂无会话</p>}
                  </div>
                ) : (
                  <div
                    className="agent-messages"
                    ref={messages}
                    aria-label="对话记录"
                    onScroll={(event) => {
                      const node = event.currentTarget;
                      followMessages.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
                      setAtBottom(followMessages.current);
                    }}
                  >
                    {transcript.map(group => {
                      if (group.kind === "tools") return <AgentTimeline key={group.id} items={group.items} />;
                      const item = group.item;
                      return (
                      <article key={item.id} className={"agent-message " + item.role}>
                        {item.role !== "user" && <small>{item.role === "error" ? "处理提示" : "Agent"}</small>}
                        {!!item.attachments?.length && <div className="agent-attachments sent">
                          {item.attachments.map((file: any) => <a key={file.id} className="agent-attachment" href={attachmentUrl(file)} download={file.name} title={file.name}>
                            {file.kind === "image" ? <img src={attachmentUrl(file, true)} alt={file.name} loading="lazy" /> : <FileText size={20} />}
                            <span>{file.name}<small>{file.size < 1048576 ? Math.max(1, Math.round(file.size / 1024)) + " KB" : (file.size / 1048576).toFixed(1) + " MB"}</small></span>
                          </a>)}
                        </div>}
                        {item.text && (item.role === "error" ? <div>{item.text}</div> : <AgentMarkdown text={item.text} />)}
                        {item.streaming && <span className="stream-caret" />}
                      </article>
                      );
                    })}
                    {running && (reconnecting || phase !== "responding") && (reconnecting || !toolRunning) && <div className="agent-running" role="status" data-phase={reconnecting ? "reconnecting" : phase}>
                      <LoaderCircle className="spin" size={13} />
                      {reconnecting ? "正在重连…" : phase === "thinking" ? "Thinking" : phase === "tool" ? "调用工具…" : "等待模型响应…"}
                    </div>}
                  </div>
                )}
              </div>
            </div>
            {view === "chat" && error && <p className="agent-error" role="alert">{error}</p>}
            {view === "chat" && deletedSession && <div className="agent-undo" role="status"><span>已删除「{deletedSession.title}」</span><button disabled={waiting} onClick={undoDelete}>撤销</button><button className="icon-btn" title="关闭提示" aria-label="关闭提示" onClick={() => setDeletedSession(null)}><X size={13} /></button></div>}
            <div className="agent-compose">
              {view === "chat" && (!!attachments.length || uploading) && <div className="agent-attachments drafts" aria-label="待发送附件">
                {attachments.map(file => <div className="agent-attachment" key={file.id} title={file.name}>
                  {file.kind === "image" ? <img src={attachmentUrl(file, true)} alt={file.name} /> : <FileText size={20} />}
                  <span>{file.name}<small>{file.size < 1048576 ? Math.max(1, Math.round(file.size / 1024)) + " KB" : (file.size / 1048576).toFixed(1) + " MB"}</small></span>
                  <button className="icon-btn" title="移除附件" aria-label={"移除附件 " + file.name} disabled={waiting} onClick={() => removeAttachment(file.id)}><X size={13} /></button>
                </div>)}
                {uploading && <span className="agent-uploading" role="status"><LoaderCircle size={14} className="spin" />上传中…</span>}
              </div>}
              {view === "chat" && composerStatus && <div className="agent-compose-status" role="status">
                <ComposerStatusIcon className={toolRunning ? "spin" : undefined} size={12} strokeWidth={1.75} aria-hidden="true" />
                <span title={composerStatus}>{composerStatus}</span>
              </div>}
              {view === "chat" && (
                <textarea
                  ref={input}
                  aria-label="给论文 Agent 的消息"
                  placeholder={full ? "输入修改要求…" : "输入消息…"}
                  rows={1}
                  value={text}
                  readOnly={waiting}
                  onPaste={event => {
                    const files = Array.from(event.clipboardData.files);
                    if (files.length) { event.preventDefault(); void uploadFiles(files); }
                  }}
                  onChange={(event) => {
                    setText(event.target.value);
                    localStorage.setItem(cachePrefix + "draft-" + (sessionId || "new"), event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                />
              )}
              <footer>
                <div className="agent-compose-actions">
                  <button
                    className="icon-btn"
                    title={full ? "收起会话" : "展开会话"}
                    aria-label={full ? "收起会话记录" : "展开会话"}
                    aria-expanded={full}
                    disabled={waiting}
                    onClick={toggleConversation}
                  ><MessagesSquare size={17} strokeWidth={1.75} />{unreadIds.length > 0 && <span className="agent-unread-badge">{unreadIds.length}</span>}</button>
                  <button className="icon-btn" title="新建会话" aria-label="新建会话" disabled={waiting} onClick={newSession}>
                    <Plus size={18} strokeWidth={1.75} />
                  </button>
                  {view === "chat" && <>
                    <button className="icon-btn" title="添加附件" aria-label="添加附件" disabled={waiting || running} onClick={() => attachmentFile.current?.click()}><Paperclip size={17} strokeWidth={1.75} /></button>
                    <input ref={attachmentFile} hidden type="file" multiple accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.rtf,.odt,.txt,.md,.tex,.bib,.csv,.tsv,.json,.yaml,.yml,.xml,.html,.css,.js,.ts,.py,.r,.c,.cpp,.h,.java,.log,.zip" onChange={event => void uploadFiles(Array.from(event.target.files || []))} />
                  </>}
                  <button
                    className="icon-btn"
                    title="Agent 设置"
                    aria-label="Agent 设置"
                    aria-pressed={view === "settings"}
                    disabled={waiting}
                    onClick={() => {
                      setView(view === "settings" ? "chat" : "settings");
                      setShowSessions(false);
                      setError("");
                      setNotice("");
                    }}
                  ><Settings2 size={17} strokeWidth={1.75} /></button>
                </div>
                <div className="agent-compose-actions">
                  {view === "chat" && (availableModels.length ? <label className="agent-model-select" title={selectedModel || defaultModel}>
                    <select aria-label="对话模型" value={selectedModel || defaultModel} disabled={waiting || running} onChange={event => void changeModel(event.target.value)}>
                      {availableModels.map(id => <option key={id} value={id}>{id}</option>)}
                    </select><ChevronDown size={13} strokeWidth={1.75} />
                  </label> : <button className="agent-choose-model" onClick={() => { setView("settings"); setShowSessions(false); }}>选择模型<ChevronDown size={13} strokeWidth={1.75} /></button>)}
                  <button className="icon-btn agent-collapse" title="收起 Agent" aria-label="收起 Agent" onClick={collapse}>
                    <ArrowDownRight size={17} strokeWidth={1.75} />
                  </button>
                  {view === "chat" && (running ? (
                    <button
                      className="agent-send"
                      title="停止本轮"
                      aria-label="停止本轮"
                      onClick={() => request("/api/agent/chat", { operation: "stop", sessionId })
                        .then(async () => { await refresh(); await onUpdated(); })
                        .catch((cause) => setError(cause.message))}
                    ><Square size={13} fill="currentColor" /></button>
                  ) : (
                    <button className="agent-send" title="发送消息" aria-label="发送消息" disabled={waiting || (!text.trim() && !attachments.length)} onClick={send}>
                      {busy ? <LoaderCircle className="spin" size={16} strokeWidth={1.75} /> : <ArrowUp size={18} strokeWidth={1.9} />}
                    </button>
                  ))}
                </div>
              </footer>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
