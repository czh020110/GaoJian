"use client";
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, BookOpen, Check, ChevronRight, Clock3, FileText, LoaderCircle, Pencil, Plus, RefreshCw, Settings2, Sparkles, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { workspacePath } from '../lib/workspaces';

type MemoryFile = { filename: string; title: string; description: string; updatedAt: string; revision?: number; content?: string; citations?: string[]; uncited_rules?: number; manual_rules?: string[] };
type MemoryDraft = { original: MemoryFile | null; revision: number; filename: string; title: string; description: string; content: string };
type MemoryReference = { reference_id: string; annotation_number: string; quote: string; body: string; resolution: string; completed: boolean; author: string; created_at: string; completed_at?: string; completed_by?: string; completed_provider?: string; version_refs: { id: string; number: string; label: string; createdAt: string }[] };
type SummaryVersion = { number?: string; id: string; label: string; createdAt: string; total: number; summarized: number; pending: number; notes: { number?: string; id: string; body: string; summarized: boolean; origin: string; completed: boolean }[] };
type Counts = { total: number; completed: number; remaining: number };
type MemoryOverview = { coverage: Counts; progress: Counts & { active: boolean; running: boolean } };
type MemoryData = MemoryOverview & { revision: number; updatedAt?: string | null; index: string; files: MemoryFile[]; can_edit: boolean; can_configure: boolean; settings: { enabled: boolean; model: string }; connection: { ready: boolean; models: string[]; default_model: string }; versions: SummaryVersion[]; jobs: { id: string; versionId: string; status: string; error?: string; automatic: number }[] };
const stamp = (value: string) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function CoverageRing({ counts }: { counts?: Counts }) {
  if (!counts) return null;
  return <svg className="memory-coverage-ring" viewBox="0 0 24 24" role="progressbar" aria-label="工作区记忆总结覆盖率" aria-valuemin={0} aria-valuemax={counts.total || 1} aria-valuenow={counts.completed} aria-valuetext={`已总结 ${counts.completed}，未总结 ${counts.remaining}，共 ${counts.total}`}>
    <title>{`已总结 ${counts.completed} · 未总结 ${counts.remaining} · 共 ${counts.total}`}</title>
    <circle className="memory-ring-track" cx="12" cy="12" r="9"/>
    <circle className="memory-ring-fill" cx="12" cy="12" r="9" pathLength="100" strokeDasharray="100" strokeDashoffset={100 - (counts.total ? counts.completed / counts.total * 100 : 0)}/>
  </svg>;
}
function QueueProgress({ progress }: { progress?: MemoryOverview['progress'] }) {
  if (!progress?.active || !progress.remaining) return null;
  const label = `已处理 ${progress.completed} · 剩余 ${progress.remaining} · 共 ${progress.total}`;
  return <span className="memory-queue-progress" title={label} role="status" aria-label={label}>
    {progress.running ? <LoaderCircle size={13} className="spin" aria-hidden="true"/> : <Clock3 size={13} aria-hidden="true"/>}
    <span className="memory-queue-bar" role="progressbar" aria-label="记忆总结队列" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.completed}><span style={{ width: `${progress.completed / progress.total * 100}%` }}/></span>
    <span className="memory-queue-count" aria-hidden="true"><Check size={10}/>{progress.completed}<span>·</span><Clock3 size={10}/>{progress.remaining}</span>
  </span>;
}

function MemoryText({ text, onFile, onReference, preview = false }: { text: string; onFile: (filename: string) => void; onReference?: (id: string) => void; preview?: boolean }) {
  return <div className="agent-markdown memory-markdown"><Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={{
    a({ href, children }) {
      if (onReference && /^#memory-R\d{3,}$/.test(href || '')) {
        const id = href!.slice(8);
        if (preview) return <sup className="memory-citation">{children}</sup>;
        return <sup className="memory-citation"><button title={`查看引用 ${id}`} aria-label={`查看引用 ${id}`} onClick={() => onReference(id)}>{children}</button></sup>;
      }
      let filename = ''; try { filename = decodeURIComponent(href || ''); } catch {}
      if (preview) return <span>{children}</span>;
      return filename && /^[\p{L}\p{N}][\p{L}\p{N}_.-]*\.md$/u.test(filename)
        ? <a href={href} onClick={event => { event.preventDefault(); onFile(filename); }}>{children}<ChevronRight size={13}/></a>
        : <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
    }, img() { return null; },
  }}>{text}</Markdown></div>;
}

export default function WorkspaceMemory({ workspaceId, workspaceName }: { workspaceId: string; workspaceName: string }) {
  const [open, setOpen] = useState(false), [tab, setTab] = useState<'index' | 'versions' | 'settings'>('index');
  const [data, setData] = useState<MemoryData | null>(null), [file, setFile] = useState<MemoryFile | null>(null);
  const [reference, setReference] = useState<MemoryReference | null>(null), [referenceLoading, setReferenceLoading] = useState(false);
  const referenceRequest = useRef(0), referencePanel = useRef<HTMLElement>(null);
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [reading, setReading] = useState(false);
  const [enabled, setEnabled] = useState(false), [model, setModel] = useState('');
  const [retry, setRetry] = useState<SummaryVersion | null>(null);
  const [editor, setEditor] = useState<MemoryDraft | null>(null), [preview, setPreview] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), requestId = useRef(0), live = useRef(false), settingsDirty = useRef(false);
  const endpoint = workspacePath('/api/memory', workspaceId);
  async function request(path = '', body?: object, signal?: AbortSignal) {
    const response = await fetch(endpoint + path, { ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' as const }), signal });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || '无法读取记忆'), { status: response.status });
    return result;
  }
  async function load(signal?: AbortSignal) {
    const result = await request('', undefined, signal);
    if (!live.current || signal?.aborted) return;
    setData(result);
    setOverview(result);
    if (!settingsDirty.current) { setEnabled(result.settings.enabled); setModel(result.settings.model); }
  }
  useEffect(() => {
    live.current = true;
    const controller = new AbortController();
    let polling = false;
    const refresh = async () => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      try {
        if (open) await load(controller.signal);
        else {
          const result = await request('&status=1', undefined, controller.signal);
          if (!controller.signal.aborted) setOverview(result);
        }
      } catch (cause) { if (open && !controller.signal.aborted) setError((cause as Error).message); }
      finally { polling = false; }
    };
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { live.current = false; ++requestId.current; controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [open, workspaceId]);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  async function showReference(id: string) {
    const sequence = ++referenceRequest.current; setReferenceLoading(true); setReference(null); setError('');
    try { const value = await request('&reference_id=' + encodeURIComponent(id)); if (live.current && sequence === referenceRequest.current) setReference(value); }
    catch (cause) { if (live.current && sequence === referenceRequest.current) setError((cause as Error).message); }
    finally { if (live.current && sequence === referenceRequest.current) setReferenceLoading(false); }
  }
  useEffect(() => { if (reference) referencePanel.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [reference]);
  async function showFile(filename: string) {
    ++referenceRequest.current; setReference(null); setReferenceLoading(false);
    const id = ++requestId.current;
    setReading(true); setError(''); setTab('index');
    try { const value = await request('&filename=' + encodeURIComponent(filename)); if (live.current && id === requestId.current) setFile(value); }
    catch (cause) { if (live.current && id === requestId.current) setError((cause as Error).message); }
    finally { if (live.current && id === requestId.current) setReading(false); }
  }
  useEffect(() => {
    if (!file || !data || editor) return;
    const current = data.files.find(item => item.filename === file.filename);
    if (!current) setFile(null);
    else if (current.updatedAt !== file.updatedAt) void showFile(file.filename);
  }, [data?.revision, Boolean(editor)]);
  function leaveEditor() {
    if (!editor) return true;
    if (busy) return false;
    const previous = editor.original;
    const dirty = editor.filename !== (previous?.filename || '') || editor.title !== (previous?.title || '') || editor.description !== (previous?.description || '') || editor.content !== (previous?.content || '');
    if (dirty && !window.confirm('尚有未保存的记忆内容，确定放弃修改吗？')) return false;
    setEditor(null); setPreview(false); return true;
  }
  function editMemory(original: MemoryFile | null) {
    if (!data?.can_edit || busy) return;
    ++requestId.current; ++referenceRequest.current;
    setReading(false); setReference(null); setReferenceLoading(false); setError(''); setNotice(''); setPreview(false);
    setEditor({ original, revision: original?.revision ?? data.revision, filename: original?.filename || '', title: original?.title || '', description: original?.description || '', content: original?.content || '' });
  }
  async function saveFile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || busy) return;
    const fields = { filename: editor.filename.trim(), title: editor.title.trim(), description: editor.description.trim(), content: editor.content.trim() };
    if (!fields.content) { setPreview(false); setError('请填写记忆正文。'); return; }
    const filenameInput = event.currentTarget.elements.namedItem('filename') as HTMLInputElement;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\.md$/.test(fields.filename) || fields.filename.includes('..') || fields.filename.toLowerCase() === 'index.md') {
      setPreview(false); filenameInput.setCustomValidity('请输入英文 .md 文件名，例如 writing-style.md；不能使用 index.md 或包含目录。'); filenameInput.reportValidity(); return;
    }
    setBusy(true); setError(''); setNotice('');
    try {
      const value = await request('', { operation: 'save', original_filename: editor.original?.filename ?? null, expected_memory_revision: editor.revision, file: fields });
      if (!live.current) return;
      setData(current => current ? { ...current, revision: value.revision, updatedAt: value.updatedAt, index: value.index, files: value.files } : current);
      setFile(value.file); setEditor(null); setPreview(false);
      setNotice(editor.original ? '记忆已保存。' : '记忆已添加。');
    } catch (cause) {
      if (live.current) setError((cause as Error).message + ((cause as { status?: number }).status === 409 ? '。填写的内容已保留。' : ''));
    } finally { if (live.current) setBusy(false); }
  }
  async function summarize(version?: SummaryVersion, force = false) {
    setBusy(true); setError(''); setNotice('');
    try {
      await request('', { operation: 'summarize', ...(version ? { version_ids: [version.id] } : {}), include_summarized: force, model });
      setNotice('已加入总结队列，完成后会自动更新索引。'); setRetry(null); await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function saveSettings() {
    setBusy(true); setError(''); setNotice('');
    try {
      await request('', { operation: 'settings', enabled, model }); settingsDirty.current = false;
      await load(); setNotice(enabled ? '自动沉淀已开启，已有待总结版本也会依次处理。' : '自动沉淀已关闭。');
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  function close() { if (!leaveEditor()) return; dialog.current?.close(); setOpen(false); }
  const active = data?.progress.active || data?.jobs.some(job => job.status === 'running');
  const pending = data?.versions.filter(version => version.id !== 'current').reduce((sum, version) => sum + version.pending, 0) || 0;
  const models = [...new Set([model, ...(data?.connection.models || []), data?.connection.default_model].filter(Boolean))] as string[];
  function showMemory(page: typeof tab = 'index') { if (!leaveEditor()) return; ++referenceRequest.current; setReference(null); setReferenceLoading(false); setData(null); setFile(null); setError(''); setNotice(''); setTab(page); setRetry(null); settingsDirty.current = false; setOpen(true); }
  return <><span className="memory-trigger-group"><button className="btn quiet memory-trigger" title="工作区记忆" aria-label="工作区记忆" onClick={() => showMemory()}><BookOpen size={15} strokeWidth={1.75}/><span>记忆</span><CoverageRing counts={overview?.coverage}/></button>
    {overview?.progress.active && overview.progress.remaining > 0 && <button className="memory-queue-trigger" aria-label="查看记忆总结进度" onClick={() => showMemory('versions')}><QueueProgress progress={overview.progress}/></button>}</span>
    {open && <dialog ref={dialog} className="workspace-memory" aria-labelledby="memory-title" onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="memory-shell"><header className="memory-header"><div><span className="memory-eyebrow">WORKSPACE MEMORY</span><h2 id="memory-title">工作区记忆 <span>{workspaceName}</span></h2></div><div className="memory-header-progress"><CoverageRing counts={overview?.coverage}/><QueueProgress progress={overview?.progress}/><button className="icon-btn" aria-label="关闭记忆" onClick={close}><X size={17} strokeWidth={1.75}/></button></div></header>
      <nav className="memory-tabs" aria-label="记忆页面">{([['index', '主题索引'], ['versions', '总结记录'], ['settings', '自动沉淀']] as const).map(([key, label]) => <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => { if (!leaveEditor()) return; ++requestId.current; setReading(false); setTab(key); setRetry(null); }}>{key === 'index' ? <FileText size={14} strokeWidth={1.75}/> : key === 'versions' ? <Check size={14} strokeWidth={1.8}/> : <Settings2 size={14} strokeWidth={1.75}/>} {label}</button>)}</nav>
      {error && <p className="memory-message error" role="alert">{error}</p>}{notice && <p className="memory-message" role="status">{notice}</p>}
      {!data ? <div className="memory-empty" role="status"><LoaderCircle className="spin" size={22}/><p>正在读取工作区记忆…</p></div> : <>
      <div className="memory-body">
        {tab === 'index' && <>
          <div className="memory-section-heading"><div>{editor ? <><h3>{editor.original ? '编辑记忆' : '添加记忆'}</h3><p>把可复用的偏好与经验留在当前工作区。</p></> : file ? <button className="memory-back" onClick={() => { ++requestId.current; setReading(false); setFile(null); setError(''); setNotice(''); }}><ArrowLeft size={14}/>返回主题索引</button> : <><h3>{data.files.length} 个主题</h3><p>从批注中提炼，或手动补充可复用的修改偏好。</p></>}</div>{!editor && <div className="memory-section-actions">{data.can_edit && <button className="btn quiet" disabled={busy || reading} onClick={() => editMemory(file)}>{file ? <Pencil size={14}/> : <Plus size={14}/>} {file ? '编辑记忆' : '添加记忆'}</button>}<button className="btn quiet" disabled={busy || active || !data.can_edit || !data.connection.ready || !pending} onClick={() => void summarize()}>{active ? <LoaderCircle size={14} className="spin"/> : <Sparkles size={14}/>} {active ? '正在总结' : '总结待处理版本'}</button></div>}</div>
          {editor ? <form className="memory-editor" aria-label={editor.original ? '编辑记忆' : '添加记忆'} onSubmit={event => void saveFile(event)}>
            <fieldset disabled={busy}>
              <div className="memory-editor-fields"><label htmlFor="memory-topic">主题名称<input id="memory-topic" name="title" required maxLength={100} autoFocus value={editor.title} placeholder="例如：术语使用规范" onChange={event => setEditor({ ...editor, title: event.target.value })}/></label>
              <label htmlFor="memory-filename">文件名<input id="memory-filename" name="filename" required maxLength={99} value={editor.filename} placeholder="writing-style.md" autoCapitalize="none" spellCheck={false} onChange={event => { event.target.setCustomValidity(''); setEditor({ ...editor, filename: event.target.value }); }}/><small>英文名，以 .md 结尾</small></label></div>
              <label htmlFor="memory-description">一句话描述<input id="memory-description" name="description" required maxLength={300} value={editor.description} placeholder="说明这个主题记录哪一类偏好与经验" onChange={event => setEditor({ ...editor, description: event.target.value })}/></label>
              <div className="memory-editor-body-heading"><label htmlFor="memory-content">正文</label><div className="memory-editor-modes" role="group" aria-label="正文显示方式"><button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</button><button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>预览</button></div></div>
              <textarea id="memory-content" name="content" className={preview ? 'memory-editor-hidden' : undefined} required={!preview} maxLength={64000} value={editor.content} placeholder="记录适用情形、具体做法和必要的例子，支持 Markdown。" spellCheck={false} onChange={event => setEditor({ ...editor, content: event.target.value })}/>
              {preview && <div className="memory-editor-preview">{editor.content.trim() ? <MemoryText text={editor.content} onFile={() => {}} onReference={() => {}} preview/> : <p>填写正文后，可在这里预览。</p>}</div>}
              <p className="memory-editor-hint">支持 Markdown；已有的批注引用可在正文中保留。</p>
            </fieldset>
            <div className="memory-editor-footer"><button className="btn quiet" type="button" disabled={busy} onClick={() => { if (leaveEditor()) setError(''); }}>取消</button><button className="btn primary" type="submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={14}/> : <Check size={14}/>} {busy ? '正在保存' : editor.original ? '保存修改' : '添加记忆'}</button></div>
          </form> : reading ? <div className="memory-empty" role="status"><LoaderCircle className="spin" size={22}/><p>正在读取主题…</p></div> : file ? <article className="memory-article"><div className="memory-file-meta"><FileText size={13}/><code>{file.filename}</code>{!!file.manual_rules?.length && <span>人工补充</span>}<time>{stamp(file.updatedAt)}</time></div><h3>{file.title}</h3><p className="memory-description">{file.description}</p>{Boolean(file.uncited_rules) && <p className="memory-reference-notice">这份记忆有 {file.uncited_rules} 条规则尚未关联批注引用。引用只有确实源自具体批注时才必须；重新提炼时会依据原批注补上真实引用，已有正文不会被猜配来源。<button className="memory-text-button" onClick={() => setTab('versions')}>查看总结记录 <ChevronRight size={12}/></button></p>}<MemoryText text={file.content || ''} onFile={filename => void showFile(filename)} onReference={id => void showReference(id)}/>
          {referenceLoading && <div className="memory-reference-loading" role="status"><LoaderCircle size={14} className="spin"/>正在读取引用…</div>}
          {reference && <aside className="memory-reference-panel" ref={referencePanel} aria-label={`批注引用 ${reference.reference_id}`}><header><div><code>{reference.reference_id}</code><span>{reference.annotation_number}</span></div><button className="icon-btn" aria-label="关闭引用" onClick={() => { ++referenceRequest.current; setReference(null); }}><X size={15}/></button></header><div className="memory-reference-versions">{reference.version_refs.map(version => <span key={version.id} title={version.createdAt}><code>{version.number}</code>{version.label}</span>)}</div>{reference.quote && <blockquote>{reference.quote}</blockquote>}<section><h4>原批注 <span>{reference.author}{reference.created_at ? ' · ' + stamp(reference.created_at) : ''}</span></h4><p>{reference.body}</p></section><section><h4>{reference.completed ? '处理结果' : '处理结果草稿'}<span>{[reference.completed_provider, reference.completed_by].filter(Boolean).join(' · ')}{reference.completed_at ? ' · ' + stamp(reference.completed_at) : ''}</span></h4><p>{reference.resolution || '无处理结果'}</p></section></aside>}
          </article> : data.files.length ? <div className="memory-index"><MemoryText text={data.index} onFile={filename => void showFile(filename)}/></div> : <div className="memory-empty"><BookOpen size={30} strokeWidth={1}/><h3>先留下几条有用的偏好</h3><p>批注会成为有依据的写作记忆；没有可复用内容时，不会生成空泛规则。</p><button className="memory-text-button" onClick={() => setTab('versions')}>查看待总结的版本 <ArrowUpRight size={13}/></button></div>}
          {!data.connection.ready && <p className="memory-footnote">尚未配置内置模型连接。可在 Agent 设置中配置 API 或登录，也可用 MCP / GaoJian skill 生成并更新记忆。</p>}
        </>}
        {tab === 'versions' && <><div className="memory-section-heading"><div><h3>批注的总结进度</h3><p>内容相同的批注跨版本只提炼一次；更新后的意见与处理结果会重新进入待总结。</p></div></div>
          {data.versions.length ? data.versions.map(version => {
            const job = data.jobs.find(item => item.versionId === version.id);
            return <section className="memory-version" key={version.id}><div className="memory-version-heading"><div><h4>{version.number && <code className="memory-version-number">{version.number}</code>}{version.label}</h4><span>{stamp(version.createdAt)} · {version.total ? `${version.summarized} / ${version.total} 条已总结` : '无可总结批注'}</span></div>{data.can_edit && version.total > 0 && <button className="btn quiet" disabled={busy || active || !data.connection.ready} onClick={() => version.pending ? void summarize(version) : setRetry(version)}><RefreshCw size={13}/>{job?.status === 'running' ? '正在总结' : version.pending ? '总结此版本' : '重新提炼'}</button>}</div>
            {job?.error && <p className="memory-job-error" role="status">{job.error}</p>}
            {job?.status === 'queued' && <p className="memory-job-state">已排队，等待模型连接与前序任务；也可用外部 Agent 总结</p>}
            {version.total > 0 && <details><summary>查看批注标记 <ChevronRight size={12}/></summary><ul>{version.notes.map((note, i) => <li key={note.id + ':' + i}><span className={note.summarized ? 'memory-covered' : 'memory-pending'}>{note.summarized ? <Check size={13}/> : <span/>}{note.summarized ? '已总结' : '待总结'}</span><div><p>{note.body}</p><small>{note.number ? note.number + " · " : ""}{note.origin === 'ai' ? 'AI 批注' : '人工批注'} · {note.completed ? '已处理' : '未处理'}</small></div></li>)}</ul></details>}</section>;
          }) : <div className="memory-empty"><p>还没有已保存的版本或批注。</p></div>}
          {retry && <div className="memory-retry"><p>从「{retry.label}」重新提炼，并依次重放后续版本及当前稿的意见，确保较新的偏好最后更新。</p><div><button className="btn quiet" onClick={() => setRetry(null)}>取消</button><button className="btn primary" disabled={busy} onClick={() => void summarize(retry, true)}>确认重新提炼</button></div></div>}
        </>}
        {tab === 'settings' && <div className="memory-settings"><div className="memory-setting-row"><div><h3>按版本自动沉淀</h3><p>保存新版本后，自动提炼其中尚未总结的批注。开启时也会补充处理已有版本。</p></div><label className="memory-switch"><input type="checkbox" aria-label="开启自动沉淀" checked={enabled} disabled={!data.can_configure || busy} onChange={event => { settingsDirty.current = true; setEnabled(event.target.checked); }}/><span aria-hidden="true"/></label></div>
          <label className="memory-model-field">总结模型<input list="memory-models" value={model} disabled={(!data.can_configure && !data.can_edit) || busy} placeholder={data.connection.default_model ? `默认：${data.connection.default_model}` : '填写模型 ID'} onChange={event => { settingsDirty.current = true; setModel(event.target.value); }}/></label><datalist id="memory-models">{models.map(value => <option value={value} key={value}/>)}</datalist>
          <p className="memory-footnote">自动任务使用开启者的私有模型连接；手动总结使用当前账号的连接。每个工作区独立保存记忆与开关。</p>
          {!data.connection.ready && <p className="memory-connection-note">当前账号尚未连接内置模型。配置 API 或登录后，排队的自动任务会继续；无需内置连接的外部总结始终可用。</p>}
          {data.can_configure ? <button className="btn primary" disabled={busy} onClick={() => void saveSettings()}>{busy ? <LoaderCircle size={14} className="spin"/> : <Check size={14}/>}保存设置</button> : <p className="memory-footnote">自动沉淀由工作区拥有者设置。有正文编辑权限的协作者可主动更新记忆。</p>}
          <div className="memory-external"><h4>通过外部 Agent 总结</h4><p>让 Agent 调用 <code>summarize_workspace_memory</code> 获取待总结批注，再调用 <code>update_workspace_memory</code> 保存。所有记忆工具均需填写工作区名称 <strong>{workspaceName}</strong>。</p><p>查看时先用 <code>read_workspace_memory</code> 获取索引，再传入具体文件名读取正文。</p></div>
        </div>}
      </div><footer className="memory-footer"><span>{data.settings.enabled ? '自动沉淀已开启' : '自动沉淀已关闭'}</span><span>{data.updatedAt ? '最近更新 ' + stamp(data.updatedAt) : '仅限当前工作区'} · r{data.revision}</span></footer>
      </>}
      </div>
    </dialog>}
  </>;
}
