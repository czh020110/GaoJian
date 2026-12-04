'use client';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Download, KeyRound, Link2, LoaderCircle, Pencil, Plus, Sparkles, Trash2, Unlink, X } from 'lucide-react';

type Workspace = { id: string; name: string };
type AccessKey = { id: string; name: string; workspaceIds?: string[]; workspaceId?: string | null; lastUsedAt?: string | null };
type Scope = { all: boolean; ids: string[] };
type Feedback = { target: string; message: string; error?: boolean; manualValue?: string };
type OAuthConnection = { id: string; name: string; workspaceIds: string[]; createdAt: number; lastUsedAt: number | null };
const keyScopes = (key: AccessKey) => key.workspaceIds?.length ? key.workspaceIds : key.workspaceId ? [key.workspaceId] : [];

function WorkspaceScope({ value, onChange, workspaces, disabled }: {
  value: Scope; onChange: (scope: Scope) => void; workspaces: Workspace[]; disabled: boolean;
}) {
  const choices = [...workspaces, ...value.ids.filter(id => !workspaces.some(space => space.id === id)).map(id => ({ id, name: id + '（已无访问权限）' }))];
  return <fieldset className="mcp-workspace-scope" disabled={disabled}>
    <legend>可访问的工作区</legend>
    <label><input type="checkbox" checked={value.all} onChange={event => onChange({ ...value, all: event.target.checked })} />全部工作区</label>
    {choices.map(space => <label key={space.id}><input type="checkbox" value={space.id} checked={!value.all && value.ids.includes(space.id)} onChange={event => {
      const ids = value.all ? [] : value.ids;
      onChange({ all: false, ids: event.target.checked ? [...ids, space.id] : ids.filter(id => id !== space.id) });
    }} />{space.name}</label>)}
    <p className="mcp-scope-hint">{value.all ? '包括今后创建或加入的工作区，权限仍以当前账户为准。' : value.ids.length ? '此密钥仅可访问勾选的工作区。' : '请选择至少一个工作区，或勾选全部工作区。'}</p>
  </fieldset>;
}

async function writeClipboard(value: string) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return; }
  } catch { /* Older browsers and restricted clipboard permissions use the selection fallback. */ }
  const active = document.activeElement as HTMLElement | null, selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
  const input = document.createElement('textarea');
  input.value = value; input.readOnly = true; input.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
  document.body.appendChild(input);
  try {
    input.focus({ preventScroll: true }); input.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    input.remove(); active?.focus({ preventScroll: true });
    if (selection) { selection.removeAllRanges(); for (const range of ranges) selection.addRange(range); }
  }
}

// Reserve clipboard access during the click, including browsers that require
// a user gesture before the authenticated key request has finished.
async function writePendingClipboard(value: Promise<string>) {
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    const content = value.then(text => new Blob([text], { type: 'text/plain' }));
    void content.catch(() => {});
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })]); return; }
    catch { /* Fall back to text/selection after retrieving the key. */ }
  }
  await writeClipboard(await value);
}

export default function McpSettings({ workspaceId }: { workspaceId?: string }) {
  const [tokens, setTokens] = useState<AccessKey[]>([]), [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [connections, setConnections] = useState<OAuthConnection[]>([]), [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [name, setName] = useState('外部 Agent'), [token, setToken] = useState(''), [password, setPassword] = useState('');
  const [scope, setScope] = useState<Scope>({ all: true, ids: [] }), [origin, setOrigin] = useState('');
  const [created, setCreated] = useState<{ id: string; token: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string; scope: Scope } | null>(null), [revoking, setRevoking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [loaded, setLoaded] = useState(false), [showCreate, setShowCreate] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [skillKey, setSkillKey] = useState(''), [downloading, setDownloading] = useState(false), [copyingKey, setCopyingKey] = useState<string | null>(null);
  const actionButton = useRef<HTMLButtonElement | null>(null);
  async function request(path: string, method = 'GET', data?: unknown) {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || '操作失败');
    return value;
  }
  async function refresh() {
    const [keys, spaces, linked] = await Promise.all([request('/api/auth/tokens'), request('/api/workspaces'), request('/api/auth/connections')]);
    setTokens(keys.tokens || []); setWorkspaces(spaces.workspaces || []); setConnections(linked.connections || []); setLoaded(true);
    return keys.tokens as AccessKey[];
  }
  useEffect(() => {
    setOrigin(location.origin);
    void refresh().then(keys => setShowCreate(!keys.length)).catch(cause => setFeedback({ target: 'list', message: cause.message, error: true }));
  }, []);
  const endpoint = () => origin + '/mcp';
  const connection = (key = '<MCP_API_KEY>') => JSON.stringify({ mcpServers: { gaojian: {
    type: 'http', url: endpoint(), headers: { Authorization: 'Bearer ' + key },
  } } }, null, 2);
  async function copy(value: string, target: string, message: string) {
    try { await writeClipboard(value); setFeedback({ target, message }); }
    catch { setFeedback({ target, message: '浏览器未允许自动复制，请选中下方内容手动复制。', error: true, manualValue: value }); }
  }
  async function copyAccessKey(key: AccessKey) {
    if (busy) return;
    setBusy(true); setCopyingKey(key.id); setFeedback(null);
    const secret = request('/api/auth/tokens/reveal', 'POST', { id: key.id }).then(value => {
      if (typeof value.token !== 'string' || !value.token) throw new Error('密钥读取失败，请重试。');
      return value.token as string;
    });
    try {
      try { await writePendingClipboard(secret); setFeedback({ target: key.id, message: '密钥已复制。' }); }
      catch { const value = await secret; setFeedback({ target: key.id, message: '浏览器未允许自动复制，请选中下方密钥手动复制。', error: true, manualValue: value }); }
    } catch (cause) { setFeedback({ target: key.id, message: (cause as Error).message, error: true }); }
    finally { setBusy(false); setCopyingKey(null); }
  }
  function result(target: string) {
    return feedback?.target === target && <div className={'mcp-feedback' + (feedback.error ? ' error' : '')} role={feedback.error ? 'alert' : 'status'}>
      <p>{!feedback.error && <Check size={13} />}{feedback.message}</p>
      {feedback.manualValue && <textarea aria-label="手动复制内容" readOnly value={feedback.manualValue} onFocus={event => event.currentTarget.select()} />}
    </div>;
  }
  function closeAction() {
    setEditing(null); setRevoking(null);
    requestAnimationFrame(() => actionButton.current?.focus({ preventScroll: true }));
  }
  async function create(event: React.FormEvent) {
    event.preventDefault(); if (busy || (!scope.all && !scope.ids.length)) return;
    setBusy(true); setFeedback(null);
    try {
      const value = await request('/api/auth/tokens', 'POST', { name, token: token || undefined, workspaceIds: scope.all ? [] : scope.ids, currentPassword: password });
      setCreated({ id: value.id, token: value.token }); setToken(''); setPassword('');
      await refresh(); setShowCreate(false);
    } catch (cause) { setFeedback({ target: 'create', message: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (busy || !editing || (!editing.scope.all && !editing.scope.ids.length)) return;
    setBusy(true); setFeedback(null);
    const original = tokens.find(key => key.id === editing.id)!;
    const ids = editing.scope.all ? [] : editing.scope.ids;
    const changedScope = JSON.stringify([...keyScopes(original)].sort()) !== JSON.stringify([...ids].sort());
    try {
      await request('/api/auth/tokens', 'PATCH', { id: editing.id, name: editing.name, ...(changedScope ? { workspaceIds: ids } : {}) });
      await refresh(); setFeedback({ target: editing.id, message: '密钥设置已保存，访问范围立即生效。' }); closeAction();
    } catch (cause) { setFeedback({ target: editing.id, message: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  async function revoke(key: AccessKey) {
    if (busy) return; setBusy(true); setFeedback(null);
    try {
      await request('/api/auth/tokens', 'DELETE', { id: key.id });
      if (skillKey === key.id) setSkillKey('');
      setCreated(current => current?.id === key.id ? null : current); await refresh(); setRevoking(null);
      setFeedback({ target: 'list', message: '“' + key.name + '”已撤销，使用此密钥的连接已失效。' });
    } catch (cause) { setFeedback({ target: key.id, message: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  async function downloadSkill() {
    if (downloading) return;
    setDownloading(true); setFeedback(null);
    try {
      const response = await fetch('/api/auth/skill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenId: skillKey || undefined }) });
      if (!response.ok) {
        const value = await response.json();
        throw new Error(value.error || '下载失败，请重试。');
      }
      const url = URL.createObjectURL(await response.blob()), anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'GaoJian-skill.zip'; document.body.appendChild(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      setFeedback({ target: 'skill', message: skillKey ? '下载已开始，包内已配置所选密钥；工作区范围及权限沿用该密钥。' : '下载已开始，包内不含密钥，可安全分享；首次使用时配置稿间密钥。' });
      await refresh();
    } catch (cause) { setFeedback({ target: 'skill', message: (cause as Error).message, error: true }); }
    finally { setDownloading(false); }
  }
  async function disconnect(connection: OAuthConnection) {
    if (busy) return;
    setBusy(true); setFeedback(null);
    try {
      await request('/api/auth/connections', 'DELETE', { id: connection.id });
      await refresh(); setDisconnecting(null);
      setFeedback({ target: 'connections', message: '已断开“' + connection.name + '”，该连接的访问和续期令牌已失效。' });
    } catch (cause) { setFeedback({ target: 'connections', message: (cause as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  const selectedSkillKey = tokens.find(key => key.id === skillKey);
  return <div className="mcp-settings" data-workspace={workspaceId}>
    <div className="mcp-service-heading"><span><KeyRound size={15} strokeWidth={1.75} />MCP 服务</span><small>Streamable HTTP</small></div>
    <p className="agent-hint">外部 Agent 可读取文稿、修改 LaTeX、管理批注和历史版本。此处 API Key 用于访问稿间，与模型密钥分开。</p>
    <label className="field-label">连接地址<div className="mcp-copy-field"><input aria-label="MCP 连接地址" readOnly value={endpoint()} /><button type="button" className="icon-btn" title="复制连接地址" aria-label="复制 MCP 连接地址" onClick={() => copy(endpoint(), 'endpoint', '连接地址已复制。')}>{feedback?.target === 'endpoint' && !feedback.error ? <Check size={15} strokeWidth={1.85} /> : <Copy size={15} strokeWidth={1.75} />}</button></div></label>
    {result('endpoint')}
    <section className="mcp-oauth-connections" aria-label="OAuth 授权应用">
      <div className="mcp-service-heading"><span><Link2 size={15} strokeWidth={1.75} />网页登录授权</span><small>OAuth</small></div>
      <p className="agent-hint">支持 OAuth 的客户端可使用上方同一地址连接，再登录稿间并选择工作区。授权不会改变账号的协作权限。</p>
      {loaded && !connections.length && <p className="mcp-scope-hint">尚未连接授权应用。</p>}
      {connections.map(connection => <div className="mcp-key-item" key={connection.id}>
        <div className="mcp-key-row"><div><strong>{connection.name}</strong><small>{connection.workspaceIds.length ? connection.workspaceIds.map(id => workspaces.find(space => space.id === id)?.name || id).join('、') : '全部工作区'} · {connection.lastUsedAt ? '最近使用 ' + new Date(connection.lastUsedAt).toLocaleDateString('zh-CN') : '已授权'}</small></div>
          <button type="button" className="icon-btn" title="断开连接" aria-label={'断开 OAuth 连接 ' + connection.name} disabled={busy} aria-expanded={disconnecting === connection.id} onClick={() => setDisconnecting(connection.id)}><Unlink size={14} strokeWidth={1.75} /></button>
        </div>
        {disconnecting === connection.id && <div className="mcp-revoke-confirm" role="alertdialog" aria-label={'断开授权应用 ' + connection.name} onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); setDisconnecting(null); } }}>
          <strong>断开“{connection.name}”？</strong><p>此连接将立即失效，再次使用时需要重新登录授权。</p><div className="mcp-key-actions"><button type="button" className="btn quiet" autoFocus disabled={busy} onClick={() => setDisconnecting(null)}>取消</button><button type="button" className="btn mcp-danger" disabled={busy} onClick={() => void disconnect(connection)}>{busy ? <LoaderCircle className="spin" size={13} /> : <Unlink size={13} />}确认断开</button></div>
        </div>}
      </div>)}
      {result('connections')}
    </section>
    <div className="mcp-key-list" aria-label="MCP 访问密钥">
      <div className="mcp-key-list-heading"><h4>访问密钥<span>{tokens.length}</span></h4><button type="button" className="btn quiet" disabled={busy || !loaded} aria-expanded={showCreate} onClick={() => { setShowCreate(current => !current); setEditing(null); setRevoking(null); setFeedback(null); }}><Plus size={13} />新增密钥</button></div>
      {result('list')}
      {!loaded && !feedback ? <LoaderCircle className="spin" size={15} /> : !tokens.length ? <p className="agent-hint">尚未添加访问密钥。</p> : tokens.map(key => <div className="mcp-key-item" key={key.id}>
        <div className="mcp-key-row">
          <div><strong>{key.name}</strong><small>{keyScopes(key).length ? keyScopes(key).map(id => workspaces.find(space => space.id === id)?.name || id).join('、') : '全部工作区'} · {key.lastUsedAt ? '最近使用 ' + new Date(key.lastUsedAt).toLocaleDateString('zh-CN') : '尚未使用'}</small></div>
          <button type="button" className="icon-btn" disabled={busy} title="编辑名称和工作区" aria-label={'编辑 MCP 密钥 ' + key.name} aria-expanded={editing?.id === key.id} onClick={event => {
            actionButton.current = event.currentTarget; setRevoking(null); setFeedback(null); setShowCreate(false);
            setEditing(current => current?.id === key.id ? null : { id: key.id, name: key.name, scope: { all: !keyScopes(key).length, ids: [...keyScopes(key)] } });
          }}><Pencil size={14} /></button>
          <button type="button" className="icon-btn" disabled={busy} title="复制密钥" aria-label={'复制密钥 ' + key.name} onClick={() => void copyAccessKey(key)}>{copyingKey === key.id ? <LoaderCircle className="spin" size={14} /> : feedback?.target === key.id && !feedback.error && feedback.message === '密钥已复制。' ? <Check size={14} /> : <Copy size={14} />}</button>
          <button type="button" className="icon-btn mcp-revoke-button" disabled={busy} title="撤销密钥" aria-label={'撤销 MCP 密钥 ' + key.name} aria-expanded={revoking === key.id} onClick={event => { actionButton.current = event.currentTarget; setEditing(null); setFeedback(null); setRevoking(key.id); }}><Trash2 size={14} /></button>
        </div>
        {editing?.id === key.id && <form className="mcp-key-editor" aria-label={'编辑访问密钥 ' + key.name} onSubmit={save} onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); closeAction(); } }}>
          <label className="field-label">密钥名称<input aria-label="编辑密钥名称" autoFocus value={editing.name} onChange={event => setEditing({ ...editing, name: event.target.value })} maxLength={80} required disabled={busy} /></label>
          <WorkspaceScope value={editing.scope} onChange={scope => setEditing({ ...editing, scope })} workspaces={workspaces} disabled={busy} />
          <div className="mcp-key-actions"><button type="button" className="btn quiet" disabled={busy} onClick={closeAction}>取消</button><button className="btn primary" disabled={busy || !editing.name.trim() || (!editing.scope.all && !editing.scope.ids.length)}>{busy ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />}保存设置</button></div>
        </form>}
        {revoking === key.id && <div className="mcp-revoke-confirm" role="alertdialog" aria-label={'撤销访问密钥 ' + key.name} aria-describedby={'mcp-revoke-' + key.id} onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); closeAction(); } }}>
          <strong>撤销“{key.name}”？</strong><p id={'mcp-revoke-' + key.id}>使用此密钥的外部 Agent 将立即失去访问权限，此操作无法撤销。</p>
          <div className="mcp-key-actions"><button type="button" className="btn quiet" autoFocus disabled={busy} onClick={closeAction}>取消</button><button type="button" className="btn mcp-danger" disabled={busy} onClick={() => revoke(key)}>{busy ? <LoaderCircle className="spin" size={13} /> : <Trash2 size={13} />}确认撤销</button></div>
        </div>}
        {result(key.id)}
      </div>)}
    </div>
    {created && <div className="mcp-created">
      <p>密钥已创建，可随时从访问密钥列表复制。</p><div className="mcp-copy-field"><input aria-label="新建 MCP API Key" readOnly type="password" value={created.token} /><button type="button" className="icon-btn" title="复制密钥" aria-label="复制 MCP API Key" onClick={() => copy(created.token, 'created', '密钥已复制。')}><Copy size={15} /></button></div>
      <button type="button" className="btn quiet" onClick={() => copy(connection(created.token), 'created', '含密钥的连接配置已复制。')}><Copy size={13} />复制含密钥的配置</button>
      {result('created')}
    </div>}
    {showCreate && <form onSubmit={create} className="mcp-key-form" aria-label="新建访问密钥">
      <div className="mcp-key-form-heading"><h4>新建访问密钥</h4><button type="button" className="icon-btn" aria-label="关闭新建密钥" disabled={busy} onClick={() => setShowCreate(false)}><X size={15} /></button></div>
      <label className="field-label">密钥名称<input aria-label="MCP 密钥名称" value={name} onChange={event => setName(event.target.value)} maxLength={80} required disabled={busy} /></label>
      <WorkspaceScope value={scope} onChange={setScope} workspaces={workspaces} disabled={busy} />
      <label className="field-label">API Key<input aria-label="MCP API Key" type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} placeholder="留空自动生成，或填写自定义密钥" minLength={24} maxLength={200} disabled={busy} /></label>
      <label className="field-label">当前登录密码<input aria-label="创建 MCP 密钥的登录密码" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} placeholder="验证后创建访问密钥" maxLength={128} required disabled={busy} /></label>
      {result('create')}
      <button className="btn mcp-create" disabled={busy || !loaded || !name.trim() || !password || (!scope.all && !scope.ids.length)} type="submit">{busy ? <LoaderCircle className="spin" size={14} /> : <Plus size={14} />}添加访问密钥</button>
    </form>}
    <section className="mcp-skill" aria-label="GaoJian skill 下载">
      <div className="mcp-service-heading"><span><Sparkles size={15} strokeWidth={1.75} />GaoJian skill</span><small>Python · 无需安装 MCP</small></div>
      <p className="agent-hint">完整论文协作流程与 MCP 工具。支持批注处理、双语编辑、资源和历史版本管理；附有新版获取说明，更新时保留本地密钥。</p>
      <div className="mcp-skill-download"><label className="field-label">携带的密钥<span className="select-shell"><select aria-label="Skill 携带的密钥" value={skillKey} disabled={downloading || !loaded} onChange={event => { setSkillKey(event.target.value); setFeedback(null); }}><option value="">未配置密钥（可分享）</option>{tokens.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}</select><ChevronDown size={14} strokeWidth={1.75} className="select-chevron" aria-hidden="true" /></span></label><button type="button" className="btn" disabled={downloading || !loaded} onClick={() => void downloadSkill()}>{downloading ? <LoaderCircle className="spin" size={14} strokeWidth={1.75} /> : <Download size={14} strokeWidth={1.75} />}下载 skill</button></div>
      {selectedSkillKey && <p className="mcp-scope-hint">{keyScopes(selectedSkillKey).length ? '仅可访问：' + keyScopes(selectedSkillKey).map(id => workspaces.find(space => space.id === id)?.name || id).join('、') : '全部可访问工作区，权限仍以所属账户为准。'}</p>}
      <p className="mcp-skill-warning">密钥拥有修改权限，如果不想分享密钥请选择未配置密钥的下载</p>
      {result('skill')}
    </section>
    <details className="mcp-config"><summary>客户端配置</summary><div className="mcp-config-code"><button type="button" className="icon-btn" title="复制配置模板" aria-label="复制 MCP 配置模板" onClick={() => copy(connection(), 'template', '配置模板已复制，请填入创建时保存的密钥。')}><Copy size={14} /></button><pre>{connection()}</pre></div>{result('template')}<p className="agent-hint">连接地址默认不绑定工作区；每个密钥的访问范围独立设置。将 &lt;MCP_API_KEY&gt; 替换为访问密钥。</p></details>
  </div>;
}
