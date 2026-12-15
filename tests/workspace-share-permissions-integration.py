"""Exercise a disposable instance using synthetic accounts and manuscript content."""
import http.cookiejar
import io
import json
import os
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile


BASE = os.environ.get("GAOJIAN_TEST_URL", "http://127.0.0.1:17837")
PASSWORD = "workspace-share-test-password"
FLAGS = ("canViewEarlierAnnotations", "canUseAgent", "canViewAiContributions")


class Client:
    def __init__(self):
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )

    def request(self, path, payload=None, *, method=None, status=200, binary=False):
        headers = {"Accept": "application/json, text/event-stream"}
        data = None
        if isinstance(payload, bytes):
            headers["Content-Type"] = "multipart/form-data; boundary=FixtureBoundary"
            data = payload
        elif payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode()
        request = urllib.request.Request(BASE + path, data, headers, method=method)
        try:
            response = self.opener.open(request, timeout=20)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            raw = response.read()
            assert response.status == status, (path, response.status, raw[:350])
            return raw if binary else json.loads(raw)

    def tool(self, name, **arguments):
        data = self.request("/mcp", {
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": name, "arguments": {"workspace_id": workspace, **arguments}},
        })["result"]
        assert not data.get("isError"), data
        return data["structuredContent"]["data"]


def route(path):
    return path + ("&" if "?" in path else "?") + "workspace=" + workspace


def document(client, path="/api/state?init=1"):
    return client.request(route(path))


def action(client, kind, **fields):
    return client.request(route("/api/action"), {"id": str(uuid.uuid4()), "kind": kind, **fields})


def comment(client, body):
    annotation = {"id": str(uuid.uuid4()), "blockId": block, "lang": "en", "quote": "", "body": body}
    return annotation["id"], action(client, "comment", comment=annotation)["revision"]


def change_access(**flags):
    owner.request(route("/api/shares"), {"userId": member_id, **flags}, method="PATCH")


def comment_ids(items):
    return {item["id"] for item in items}


def version(client, identifier):
    return client.request(route("/api/versions?review=1&id=" + identifier))


def exported_comments(client, identifier=None):
    path = "/api/files?export=1" + ("&version=" + identifier if identifier else "")
    with zipfile.ZipFile(io.BytesIO(client.request(route(path), binary=True))) as archive:
        return json.loads(archive.read("workspace-comments.json"))


owner, member, invited = Client(), Client(), Client()
owner.request("/api/auth/login", {"username": "admin", "password": "admin123"})
workspace = str(uuid.uuid4())
owner.request("/api/workspaces", {"id": workspace, "name": "Sharing " + workspace})
source = r"\documentclass{article}\begin{document}\section{Fixture}The original example text.\end{document}"
parts = [
    '--FixtureBoundary\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n',
    '--FixtureBoundary\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\n'
    + "Content-Type: text/plain\r\n\r\n" + source + "\r\n",
    "--FixtureBoundary--\r\n",
]
owner.request(route("/api/import"), "".join(parts).encode())
state = document(owner)
block = next(key for key, value in state["state"]["blocks"].items() if "The original example" in value["en"])
earlier, rev = comment(owner, "Earlier archived note")
action(owner, "resolve", commentId=earlier, resolution="Reviewed before sharing", expectedRevision=rev)
old_version = action(owner, "checkpoint", label="Before joining")["state"]["checkpoint"]["id"]
live, rev = comment(owner, "Existing open human discussion")

for client, name in [(member, "shared_member"), (invited, "shared_invited")]:
    client.request("/api/auth/register", {"username": name + workspace[:8], "password": PASSWORD}, status=201)
member_id = member.request("/api/auth/session")["id"]
default_invite = owner.request(route("/api/shares"), {}, status=201)
assert all(default_invite[key] is False for key in FLAGS)
member.request("/api/shares/accept", {"token": default_invite["token"]})
original_access = member.request(route("/api/participants"))["access"]
assert all(original_access[key] is False for key in FLAGS)
owner.request(route("/api/shares"), {"userId": member_id, "canUseAgent": "true"}, method="PATCH", status=400)
member.request(route("/api/shares"), {"userId": member_id, "canUseAgent": True}, method="PATCH", status=403)
for path in ("/api/agent/settings", "/api/agent/chat", "/api/agent/attachments", "/api/agent/events?id=example", "/api/memory"):
    member.request(route(path), status=403)
member.request(route("/api/agent/settings"), {"operation": "oauth-start"}, status=403)

human_reply = action(owner, "annotation_reply", commentId=live, body="A human follow-up", expectedRevision=rev)
ai_reply = owner.tool("add_annotation_reply", comment_id=live, body="An AI follow-up",
                      expected_revision=human_reply["revision"], model_provider="Claude")
ai_note = owner.tool("add_annotation", block_id=block, language="en", quote="", body="An AI annotation",
                     expected_revision=ai_reply["revision"], model_provider="Claude")
original = document(owner)["state"]["blocks"][block]["en"]
patch = owner.tool("apply_patch", expected_revision=ai_note["revision"], model_provider="Claude",
                   patches=[{"block_id": block, "language": "en", "old_text": original,
                             "new_text": original.replace("original", "revised")}])

allowed = document(member)
assert comment_ids(allowed["state"]["comments"]) == {live}
assert [reply["body"] for reply in allowed["state"]["comments"][0]["replies"]] == ["A human follow-up"]
authors = [run["by"] for run in allowed["state"]["blocks"][block]["changeTracking"]["en"]["runs"] if "by" in run]
assert authors and all(author["username"] == "admin" and "provider" not in author for author in authors)
assert "revised" in allowed["state"]["blocks"][block]["en"]
assert version(member, old_version)["comments"] == []
assert exported_comments(member, old_version) == []
assert comment_ids(exported_comments(member)) == {live}
assert comment_ids(member.tool("read_manuscript", full=True, comments="all")["comments"]) == {live}
assert member.tool("read_version", version_id=old_version, comments="all")["state"]["comments"] == []
member.request(route("/api/action"), {
    "id": str(uuid.uuid4()), "kind": "annotation_reply", "commentId": ai_note["comment_id"],
    "body": "Reply", "expectedRevision": patch["revision"],
}, status=404)
member.request(route("/api/annotation-reads?manuscript=" + allowed["state"]["manuscriptId"]),
               {"commentId": live, "replyId": ai_reply["reply_id"]}, status=404)

new_version = action(owner, "checkpoint", label="After joining")["state"]["checkpoint"]["id"]
assert comment_ids(version(member, new_version)["comments"]) == {live}
comparison = member.request(route("/api/versions?comparison=1&id=" + new_version))
assert "provider" not in json.dumps(comparison["blocks"][block]["changeTracking"])
paragraph = "/api/versions?" + urllib.parse.urlencode({
    "paragraph": block, "manuscript": allowed["state"]["manuscriptId"],
})
assert 'Claude' in json.dumps(owner.request(route(paragraph)))
paragraphs = member.request(route(paragraph))
assert paragraphs[0]["context"]["humanAttributionOnly"] and "provider" not in json.dumps(paragraphs)
summaries = member.request(route("/api/versions?summary=1"))
by_id = {entry["id"]: entry["summary"] for entry in summaries}
assert by_id[old_version]["resolvedHuman"] == 0
summary = by_id[new_version]
assert summary["changesHuman"] > 0 and summary["changesAi"] == summary["openAi"] == 0
assert all(a["origin"] == "human" for a in summary["contributors"])

change_access(canViewEarlierAnnotations=True)
assert comment_ids(version(member, old_version)["comments"]) == {earlier}
assert comment_ids(version(member, new_version)["comments"]) == {earlier, live}
member.request(route("/api/agent/settings"), status=403)
change_access(canUseAgent=True)
session = member.request(route("/api/agent/chat"), {"operation": "new"})["id"]
assert member.request(route("/api/agent/chat?id=" + session))["session"]["id"] == session
member.request(route("/api/memory"), status=403)
change_access(canViewAiContributions=True)
assert ai_note["comment_id"] in comment_ids(version(member, new_version)["comments"])
member.request(route("/api/memory"))
member.request(route("/api/agent/chat?id=" + session), status=404)

current = document(member)
delta = urllib.parse.urlencode({
    "since": current["revision"], "format": "3", "structure": current["state"].get("structureId", ""),
    "manuscript": current["state"]["manuscriptId"], "visibilityKey": current["visibilityKey"],
})
assert document(member, "/api/state?" + delta)["unchanged"]
change_access(canViewAiContributions=False, canViewEarlierAnnotations=False)
restricted = document(member, "/api/state?" + delta)
assert restricted["revision"] == current["revision"]
assert restricted["visibilityKey"] != current["visibilityKey"] and comment_ids(restricted["state"]["comments"]) == {live}
assert version(member, old_version)["comments"] == []
assert comment_ids(version(owner, old_version)["comments"]) == {earlier}
assert ai_note["comment_id"] in comment_ids(document(owner)["state"]["comments"])
member.request(route("/api/agent/settings"))
change_access(canUseAgent=False)
member.request(route("/api/agent/chat?id=" + session), status=403)

selected_invite = owner.request(route("/api/shares"), {name: True for name in FLAGS}, status=201)
invited.request("/api/shares/accept", {"token": selected_invite["token"]})
assert all(invited.request(route("/api/participants"))["access"][key] for key in FLAGS)
change_access(revoked=True)
member.request(route("/api/state"), status=403)
change_access(revoked=False)
restored_access = member.request(route("/api/participants"))["access"]
assert restored_access["joinedAt"] == original_access["joinedAt"]
assert all(restored_access[key] is False for key in FLAGS)
print("PASS: invitation and member toggles, history cutoff, AI attribution, state polling, Agent, MCP and export")
