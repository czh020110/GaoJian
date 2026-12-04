#!/usr/bin/env python3
"""GaoJian's dependency-free MCP client. No document-specific data lives here."""
import argparse
import base64
import json
import os
from pathlib import Path
import ssl
import sys
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, HTTPSHandler

ROOT = Path(__file__).resolve().parent.parent
PROVIDERS = ("ChatGPT", "Claude", "Gemini", "Qwen", "DeepSeek", "GLM", "MiniMax", "Kimi", "Hunyuan")
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")
LIMIT = 128 * 1024 * 1024
VERSION = "1.3.1"


class SkillError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise SkillError("服务地址发生重定向；请核实并更新配置，未向新地址转发密钥。")


def read_json(path, default=None):
    if not path.exists() and default is not None:
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def atomic_bytes(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".gaojian-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(value)
        os.chmod(name, 0o600)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def save_json(path, value):
    atomic_bytes(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode())


def server_url(value):
    parsed = urlsplit(value)
    if (parsed.scheme not in ("https", "http") or not parsed.hostname or
            parsed.username or parsed.password or parsed.query or parsed.fragment):
        raise SkillError("服务地址应为不带密钥、查询参数或工作区的 HTTPS MCP 地址。")
    if parsed.scheme == "http" and parsed.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise SkillError("远程服务须使用 HTTPS；HTTP 仅允许本机地址。")
    return value.rstrip("/")


def config():
    value = read_json(ROOT / "config.json", {})
    if not value.get("server_url"):
        raise SkillError("缺少 server_url，请 configure --server <服务地址/mcp>。")
    value["server_url"] = server_url(value["server_url"])
    return value


def post_mcp(url, data, headers):
    opener = build_opener(NoRedirect(), HTTPSHandler(context=ssl.create_default_context()))
    try:
        response = opener.open(Request(url, data=data, headers=headers, method="POST"), timeout=60)
        return response
    except HTTPError as error:
        raw = error.read(8192).decode("utf-8", "replace")
        try:
            detail = json.loads(raw)
            message = detail.get("error", "")
            if isinstance(message, dict):
                message = message.get("message", "")
        except ValueError:
            message = ""
        message = str(message or "请求被拒绝；请检查服务地址、密钥和权限。")
        authorization = headers.get("Authorization", "")
        if authorization.startswith("Bearer "):
            message = message.replace(authorization[7:], "[REDACTED]")
        raise SkillError("HTTP %s: %s" % (error.code, message)) from None
    except (URLError, TimeoutError, OSError) as error:
        raise SkillError("连接失败或超时；写操作结果可能已生效，请先回读再判断是否重试。%s" % type(error).__name__) from None


class MCP:
    def __init__(self, settings):
        self.url = server_url(settings["server_url"])
        self.token = settings.get("api_key", "")
        if not self.token:
            raise SkillError("未配置密钥。请提供稿间 MCP API Key，使用 configure --token-stdin 保存。")
        if not isinstance(self.token, str) or any(c in self.token for c in "\r\n"):
            raise SkillError("密钥格式无效。")
        self.seq, self.protocol, self.session = 0, "", ""
        result = self.rpc("initialize", {"protocolVersion": PROTOCOLS[0], "capabilities": {},
                          "clientInfo": {"name": "gaojian-skill", "version": VERSION}})
        self.protocol = result["protocolVersion"]
        if self.protocol not in PROTOCOLS:
            raise SkillError("服务端使用不支持的 MCP 协议版本，请同步 skill。")
        self.rpc("notifications/initialized", notification=True)
        self._tools = None

    def rpc(self, method, params=None, notification=False):
        self.seq += 1
        payload = {"jsonrpc": "2.0", "method": method}
        if not notification:
            payload["id"] = self.seq
        if params is not None:
            payload["params"] = params
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "Authorization": "Bearer " + self.token}
        if self.protocol:
            headers["MCP-Protocol-Version"] = self.protocol
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        with post_mcp(self.url, json.dumps(payload, ensure_ascii=False).encode(), headers) as response:
            self.session = response.headers.get("Mcp-Session-Id", self.session)
            if notification and response.status in (200, 202, 204):
                return None
            if "text/event-stream" in response.headers.get("Content-Type", ""):
                data, total, value = [], 0, None
                for line in response:
                    total += len(line)
                    if total > LIMIT:
                        raise SkillError("响应过大。")
                    line = line.decode("utf-8").rstrip("\r\n")
                    if line.startswith("data:"):
                        data.append(line[5:].lstrip(" "))
                    elif not line and data:
                        raw_event = "\n".join(data); data = []
                        if not raw_event.strip():
                            continue
                        event = json.loads(raw_event)
                        if event.get("id") == payload.get("id") and ("result" in event or "error" in event):
                            value = event
                            break
                if value is None:
                    raise SkillError("流式响应中断；写操作请先回读确认。")
            else:
                raw = response.read(LIMIT + 1)
                if len(raw) > LIMIT:
                    raise SkillError("响应过大。")
                value = json.loads(raw)
        if value.get("id") != payload.get("id"):
            raise SkillError("MCP 响应 ID 不匹配。")
        if "error" in value:
            raise SkillError("MCP: " + str(value["error"].get("message", "协议错误")).replace(self.token, "[REDACTED]"))
        return value["result"]

    def tools(self):
        if self._tools is None:
            self._tools, cursor, seen = {}, None, set()
            while True:
                result = self.rpc("tools/list", {"cursor": cursor} if cursor else {})
                self._tools.update({tool["name"]: tool for tool in result.get("tools", [])})
                cursor = result.get("nextCursor")
                if not cursor:
                    break
                if cursor in seen:
                    raise SkillError("工具分页游标重复。")
                seen.add(cursor)
        return self._tools

    def call(self, name, args=None):
        if name not in self.tools():
            raise SkillError("服务端未提供此工具：" + name)
        values = args or {}
        needs_provider = name in ("add_annotation_reply", "resolve_annotation") or (name == "update_annotation" and values.get("status") == "completed")
        if needs_provider and values.get("model_provider") not in PROVIDERS:
            operation = "追评" if name == "add_annotation_reply" else "完成批注"
            raise SkillError(f"AI {operation}必须填写供应商。请传 --provider <已知模型家族> 或先 configure --provider <家族>。")
        result = self.rpc("tools/call", {"name": name, "arguments": values})
        structured = result.get("structuredContent", {})
        if "data" in structured:
            value = structured["data"]
        else:
            blocks = [item["text"] for item in result.get("content", []) if item.get("type") == "text"]
            try:
                value = json.loads("\n".join(blocks))
            except ValueError:
                value = {"content": result.get("content", [])}
        if result.get("isError"):
            raise SkillError(json.dumps(value, ensure_ascii=False).replace(self.token, "[REDACTED]"))
        return value


def workspace(client, choice=None):
    spaces = client.call("list_workspaces")
    remembered = read_json(ROOT / "state.json", {}).get("workspace_id")
    selected = choice if choice is not None else remembered
    matches = [item for item in spaces if item["id"] == selected]
    if not matches and selected:
        matches = [item for item in spaces if item["name"].casefold() == selected.casefold()]
    if not matches and choice is None and len(spaces) == 1:
        matches = spaces
    if len(matches) != 1:
        raise SkillError("请明确选择可访问的工作区：" + json.dumps([{"id": x["id"], "name": x["name"]} for x in spaces], ensure_ascii=False))
    state = read_json(ROOT / "state.json", {})
    state["workspace_id"] = matches[0]["id"]
    save_json(ROOT / "state.json", state)
    return matches[0]


def content_sync(block):
    baseline = block.get("baseline") or block
    if block.get("sync") == "aligned":
        return "aligned"
    changed = any(block.get(lang, "") != baseline.get(lang, "") for lang in ("en", "zh"))
    if baseline.get("sync") == "aligned" and not changed:
        return "aligned"
    aligned = block.get("alignment") or baseline.get("alignment") or (baseline if baseline.get("sync") == "aligned" else None)
    if aligned:
        en, zh = (block.get(lang, "") != aligned.get(lang, "") for lang in ("en", "zh"))
        if not en and not zh:
            return "aligned"
        if not zh:
            return "en-updated"
        if not en:
            return "zh-pending"
    return block.get("sync") if changed else baseline.get("sync")


def status(client, selected):
    args = {"workspace_id": selected["id"]}
    # Default output is unarchived-only, unhandled-first/newest-first, so the
    # newest pending annotations always sit at the top; archived annotations are
    # counted via a separate archived-only call without dumping their bodies.
    doc = client.call("read_manuscript", {**args, "full": True})
    archived_doc = client.call("read_manuscript", {**args, "comments": "archived"})
    versions = client.call("list_versions", args)
    blocks = [b for b in doc.get("blocks", []) if b.get("rendered") is not False and b.get("type") != "metadata"]
    changed = {lang: [b["id"] for b in blocks if b.get(lang, "") != (b.get("baseline") or b).get(lang, "")] for lang in ("en", "zh")}
    translations = [b for b in blocks if b.get("type") not in ("title", "author") and (b.get("en", "").strip() or b.get("zh", "").strip())]
    untranslated = [b["id"] for b in translations if not b.get("en", "").strip() or not b.get("zh", "").strip()]
    comments = doc.get("comments", [])
    archived = archived_doc.get("comments", [])
    counts = {"open": sum(c.get("status") == "open" for c in comments),
              "completed": sum(c.get("status") == "completed" for c in comments),
              "archived": len(archived),
              "deleted": sum(c.get("status") == "deleted" for c in comments)}
    pending = [c for c in comments if c.get("status") == "open"]
    return {"workspace": selected, "metadata": doc.get("metadata"), "revision": doc["revision"],
            "checkpoint": doc.get("checkpoint"), "versions": versions,
            "changes": {"modified_block_count": len(set(changed["en"] + changed["zh"])), **changed,
                        "removed_blocks": [b["id"] for b in doc.get("removed_blocks", []) if b.get("type") != "metadata"],
                        "source_changed": doc.get("source_changed", False),
                        "source_drafts": [d for d in doc.get("source_drafts", []) if d.get("base") != d.get("value")]},
            "translation": {"untranslated": untranslated,
                            "zh_pending_to_en": [b["id"] for b in translations if b["id"] not in untranslated and content_sync(b) == "zh-pending"],
                            "en_updated_review_zh": [b["id"] for b in translations if b["id"] not in untranslated and content_sync(b) == "en-updated"]},
            "annotations": {**counts, "open_human": sum(c.get("origin") == "human" for c in pending),
                            "open_ai": sum(c.get("origin") == "ai" for c in pending), "pending": pending},
            "project_files": doc.get("project_files"),
            "next_action": "report_annotation_plan_and_wait_for_confirmation_unless_user_requested_handling" if pending else "report_current_state"}


def main():
    parser = argparse.ArgumentParser(description="GaoJian — 与稿间 MCP 相同的工具及权限")
    commands = parser.add_subparsers(dest="command", required=True)
    conf = commands.add_parser("configure")
    sources = conf.add_mutually_exclusive_group()
    sources.add_argument("--token-stdin", action="store_true")
    sources.add_argument("--token-file", type=Path)
    conf.add_argument("--server"); conf.add_argument("--provider", choices=PROVIDERS)
    commands.add_parser("workspaces")
    use = commands.add_parser("use"); use.add_argument("workspace")
    tools = commands.add_parser("tools"); tools.add_argument("name", nargs="?")
    report = commands.add_parser("status"); report.add_argument("--workspace")
    memory = commands.add_parser("memory")
    memory.add_argument("--workspace", required=True); memory.add_argument("--file"); memory.add_argument("--reference"); memory.add_argument("--status", action="store_true")
    summarize = commands.add_parser("summarize-memory")
    summarize.add_argument("--workspace", required=True); summarize.add_argument("--version", action="append")
    summarize.add_argument("--again", action="store_true"); summarize.add_argument("--builtin", action="store_true"); summarize.add_argument("--model")
    summarize.add_argument("--continue-from", help="已提交的上一批 batch_id；继续同一来源选择，不重复总结")
    call = commands.add_parser("call"); call.add_argument("name")
    args_source = call.add_mutually_exclusive_group()
    args_source.add_argument("--args", default=None); args_source.add_argument("--args-file")
    download = commands.add_parser("download-file")
    download.add_argument("path"); download.add_argument("output", type=Path); download.add_argument("--version")
    upload = commands.add_parser("upload-file")
    upload.add_argument("input", type=Path); upload.add_argument("path")
    upload.add_argument("--revision", type=int, required=True); upload.add_argument("--replace", action="store_true")
    for command in (call, download, upload):
        command.add_argument("--workspace")
    for command in (call, upload):
        command.add_argument("--provider", choices=PROVIDERS)
    args = parser.parse_args()
    settings = read_json(ROOT / "config.json", {})
    if args.command == "configure":
        candidate = dict(settings)
        if args.server:
            candidate["server_url"] = server_url(args.server)
        if args.provider:
            candidate["model_provider"] = args.provider
        if args.token_stdin or args.token_file:
            raw = sys.stdin.read(1024) if args.token_stdin else args.token_file.read_text(encoding="utf-8")
            candidate["api_key"] = raw.strip()
        if not candidate.get("server_url"):
            raise SkillError("请提供 --server <HTTPS MCP 地址>。")
        client = MCP(candidate)
        spaces = client.call("list_workspaces")
        if candidate["server_url"] != settings.get("server_url") or candidate.get("api_key") != settings.get("api_key"):
            (ROOT / "state.json").unlink(missing_ok=True)
        save_json(ROOT / "config.json", candidate)
        return {"configured": True, "accessible_workspaces": [{"id": x["id"], "name": x["name"]} for x in spaces]}
    settings = config()
    client = MCP(settings)
    if args.command == "tools":
        if args.name and args.name not in client.tools():
            raise SkillError("服务端未提供此工具：" + args.name)
        return client.tools()[args.name] if args.name else list(client.tools().values())
    if args.command == "workspaces":
        return client.call("list_workspaces")
    if args.command == "use":
        return {"selected": workspace(client, args.workspace)}
    if args.command == "status":
        return status(client, workspace(client, args.workspace))
    if args.command == "memory":
        if args.file and args.reference:
            raise SkillError("--file 与 --reference 不能同时使用。")
        selected = workspace(client, args.workspace)
        value = client.call("read_workspace_memory", {"workspace_name": selected["name"], **({"filename": args.file} if args.file else {}), **({"reference_id": args.reference} if args.reference else {})})
        return value if args.status else value.get("content", value.get("index", "")) or "当前工作区暂无主题记忆。"
    if args.command == "summarize-memory":
        selected = workspace(client, args.workspace)
        if args.model and not args.builtin:
            raise SkillError("--model 用于 --builtin；外部总结由当前 Agent 直接生成。")
        if args.continue_from and (args.again or args.version or args.builtin or args.model):
            raise SkillError("--continue-from 仅与 --workspace 一起使用，继续上一批选择。")
        return client.call("summarize_workspace_memory", {"workspace_name": selected["name"],
            **({"continue_from_batch_id": args.continue_from} if args.continue_from else {"include_summarized": args.again, "use_builtin_model": args.builtin}),
            **({"version_ids": args.version} if args.version else {}), **({"model": args.model} if args.model else {})})
    if args.command == "call":
        if args.args_file:
            raw = sys.stdin.read() if args.args_file == "-" else Path(args.args_file).read_text(encoding="utf-8")
        else:
            raw = args.args or "{}"
        values = json.loads(raw)
        if not isinstance(values, dict):
            raise SkillError("工具参数必须是 JSON 对象。")
        tool = client.tools().get(args.name)
        if not tool:
            raise SkillError("服务端未提供此工具：" + args.name)
        props = tool["inputSchema"].get("properties", {})
        if "workspace_name" in props:
            target = args.workspace if args.workspace is not None else values.get("workspace_name")
            if not target:
                raise SkillError("记忆工具必须显式提供 --workspace <工作区名称> 或 workspace_name。")
            selected = workspace(client, target)
            if "workspace_name" in values and workspace(client, values["workspace_name"])["id"] != selected["id"]:
                raise SkillError("参数与 --workspace 冲突。")
            values["workspace_name"] = selected["name"]
        if "workspace_id" in props and args.name != "list_workspaces":
            selected = workspace(client, args.workspace if args.workspace is not None else values.get("workspace_id"))
            if "workspace_id" in values and workspace(client, values["workspace_id"])["id"] != selected["id"]:
                raise SkillError("参数与 --workspace 冲突。")
            values["workspace_id"] = selected["id"]
        # A correction's provider names the target identity, not the current AI.
        provider = args.provider if args.name == "set_annotation_model" else args.provider or settings.get("model_provider")
        if "model_provider" in props and provider:
            if values.get("model_provider", provider) != provider:
                raise SkillError("参数与 --provider 冲突。")
            values["model_provider"] = provider
        return client.call(args.name, values)
    selected = workspace(client, args.workspace)
    values = {"workspace_id": selected["id"], "path": args.path}
    if args.command == "download-file":
        if args.version:
            values["version_id"] = args.version
        chunks, offset, revision = [], 0, None
        while True:
            result = client.call("read_project_file", {**values, "encoding": "base64", "offset": offset, "length": 65536})
            if revision is not None and revision != result["revision"] and not args.version:
                raise SkillError("下载期间工作区发生变化，未保存不一致文件，请重新下载。")
            revision = result["revision"]
            chunks.append(base64.b64decode(result["content"], validate=True))
            if not result["has_more"]:
                break
            if result["next_offset"] <= offset:
                raise SkillError("文件分页没有继续前进。")
            offset = result["next_offset"]
        atomic_bytes(args.output, b"".join(chunks))
        return {"downloaded": str(args.output.resolve()), "bytes": sum(map(len, chunks)), "revision": revision}
    if args.input.stat().st_size > 40 * 1024 * 1024:
        raise SkillError("单个文件不能超过 40 MB。")
    values.update(content=base64.b64encode(args.input.read_bytes()).decode(), encoding="base64", expected_revision=args.revision, replace=args.replace)
    if args.provider or settings.get("model_provider"):
        values["model_provider"] = args.provider or settings["model_provider"]
    return client.call("write_project_file", values)


if __name__ == "__main__":
    try:
        result = main()
        print(result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, indent=2))
    except (SkillError, ValueError, KeyError, OSError) as error:
        message = str(error)
        try:
            secret = read_json(ROOT / "config.json", {}).get("api_key")
            if secret:
                message = message.replace(secret, "[REDACTED]")
        except (ValueError, OSError):
            pass
        print(json.dumps({"error": message}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
