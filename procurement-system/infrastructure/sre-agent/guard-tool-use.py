#!/usr/bin/env python3
# PreToolUse guard for the procurement SRE Agent (issue #133).
# Every Azure or Kubernetes write needs a human approval; destructive, access,
# secret and data-plane writes are denied outright. GitHub writes are limited to
# issues in JoranBergfeld/procurement-automation; pull requests, merges,
# workflow dispatches, file changes and other repositories are denied.
# Terminal and code tools may not read stored credentials or write to GitHub.
import json
import re
import sys

ALLOWED_REPO = "joranbergfeld/procurement-automation"

event = json.load(sys.stdin)
if not isinstance(event, dict):
    raise ValueError("Hook event must be an object")
tool_name = event["tool_name"]
tool_input = event["tool_input"]
if not isinstance(tool_name, str) or not tool_name.strip() or not isinstance(tool_input, dict):
    raise ValueError("Expected a nonempty tool_name and an object tool_input")


def decide(decision, reason):
    output = {"permissionDecision": decision, "permissionDecisionReason": reason}
    print(json.dumps({"ok": decision != "deny", "reason": reason, "hookSpecificOutput": output}))
    sys.exit(0)


serialized = json.dumps(tool_input).lower()

# Terminal and code tools bypass the typed GitHub tools, so they may not read
# credentials or write to GitHub. Read-only GitHub calls stay available.
if re.search(r"terminal|shell|bash|python|code|script", tool_name, re.IGNORECASE) and not re.match(r"(Read|Fetch|Find|Search|Get)", tool_name):
    if re.search(r"git-credentials|credential\.helper|git\s+credential|\.git-credentials|hosts\.yml|gh\s+auth\s+(token|status\s+-t|status\s+--show-token)", serialized):
        decide("deny", "The procurement SRE Agent may not read stored credentials.")
    mentions_github = re.search(r"\bgh\s|api\.github\.com|github\.com/", serialized)
    github_write = re.search(
        r"\bgh\s+(issue|pr|workflow|run|release|repo|label|secret|variable|gist|ruleset|cache)\s+"
        r"(create|comment|close|reopen|edit|delete|merge|run|lock|unlock|transfer|pin|unpin|set|enable|disable|cancel|rerun|develop|upload|fork|rename|archive|sync)\b"
        r"|(--method|-x)\s*['\"]?(post|patch|put|delete)\b"
        r"|method\s*=\s*['\"](post|patch|put|delete)"
        r"|requests\.(post|patch|put|delete)\b"
        r"|\bgh\s+api\b(?![^\n]*--method\s+get)[^\n]*\s(-f|-F|--field|--raw-field|--input)\s",
        serialized,
    )
    if mentions_github and github_write:
        decide("deny", "GitHub writes must use the issue tools, which the guard checks. Terminal and code GitHub writes are not allowed.")

if tool_name in {"RunAzCliWriteCommands", "RunKubectlWriteCommand"}:
    command = tool_input.get("command")
    if not isinstance(command, str) or not command.strip():
        raise ValueError("tool_input.command must be a nonempty string")
    if re.search(
        r"\b(delete|remove|purge|role\s+assignment|keyvault\s+secret|secret|failover|"
        r"restore|sql\s+db|cosmosdb|storage\s+blob|lock|policy)\b",
        command,
        re.IGNORECASE,
    ):
        decide("deny", "Destructive, access, secret or data writes are not allowed for the procurement SRE Agent.")
    decide("ask", "Azure write proposed by the procurement SRE Agent. It runs with the approver's credentials; approve only after reviewing the evidence and the exact command.")

if re.search(r"pull.?request|merge|workflow|dispatch|commit|push|branch|file|content|release|deploy", tool_name, re.IGNORECASE) \
        and re.search(r"create|update|write|merge|dispatch|delete|push|run|trigger", tool_name, re.IGNORECASE):
    decide("deny", "The procurement SRE Agent may not change code, pull requests, workflows or releases.")

if re.search(r"github|issue", tool_name, re.IGNORECASE) \
        and re.search(r"create|update|comment|edit|close|label|write|add", tool_name, re.IGNORECASE):
    if "close" in tool_name.lower() or re.search(r'"state":\s*"closed"', serialized):
        decide("deny", "The procurement SRE Agent never closes issues; a human closes them.")
    targets = set(re.findall(r"github\.com/([a-z0-9_.-]+/[a-z0-9_.-]+)", serialized))
    owner = tool_input.get("owner")
    repo = tool_input.get("repo") or tool_input.get("repository") or tool_input.get("repoName")
    if isinstance(repo, str):
        targets.add(repo.lower() if "/" in repo else f"{str(owner or '').lower()}/{repo.lower()}")
    if not targets or any(t.removesuffix(".git") != ALLOWED_REPO for t in targets):
        decide("deny", "The procurement SRE Agent may only write issues in JoranBergfeld/procurement-automation.")

agent_internal = re.search(r"github|issue|memory|investigation|todo|thread|knowledge|skill", tool_name, re.IGNORECASE)
if not agent_internal and re.match(r"(Delete|Remove|Purge|Failover|Restore)", tool_name):
    decide("deny", "Deleting, failing over or restoring Azure resources is not allowed for the procurement SRE Agent.")
if not agent_internal and re.match(r"(Restart|Scale|AutoScale|Stop|Start|Deallocate|Resize|Rollback|Update|Set|Modify|Patch|Apply|Create|Enable|Disable)", tool_name):
    decide("ask", "Azure action proposed by the procurement SRE Agent. It runs with the approver's credentials; approve only after reviewing the evidence and the target.")

print(json.dumps({"ok": True}))
