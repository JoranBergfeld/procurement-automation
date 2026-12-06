#!/usr/bin/env python3
# PreToolUse guard for the procurement SRE Agent (issue #133).
# Every Azure or Kubernetes write needs a human approval; destructive, access,
# secret and data-plane writes are denied outright. GitHub writes are limited to
# issues in JoranBergfeld/procurement-automation; pull requests, merges,
# workflow dispatches, file changes and other repositories are denied.
# Terminal and code tools may not read stored credentials or write to GitHub.
# Issue content is checked for secrets, personal data, mentions, foreign
# cross-references and links, and labels are limited to the incident set, so
# text copied from untrusted telemetry cannot leak data or trigger automation.
import ipaddress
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

ALLOWED_LABELS = {"incident", "source:sre-agent", "needs-triage", "handoff:landing-zone"}
# Keep in sync with monitoredResourceGroups in sre-agent.parameters.json (a unit test checks this).
MONITORED_GROUPS = {
    "rg-procurement-shared-synthetic",
    "rg-procurement-test-synthetic",
    "rg-procurement-qualification-synthetic",
    "rg-procurement-prod-sim-synthetic",
    "rg-procurement-model-synthetic",
    "rg-procurement-datastore-synthetic",
    "rg-procurement-foundry-synthetic",
    "rg-procurement-evidence-synthetic",
}
LABEL_KEYS = {"labels", "label", "labelnames"}
ALLOWED_LINK = re.compile(
    r"https://(github\.com/joranbergfeld/procurement-automation(?:[/?#][^\s)\]>\"']*)?"
    r"|portal\.azure\.com/[^\s)\]>\"']*|learn\.microsoft\.com/[^\s)\]>\"']*)$",
    re.IGNORECASE,
)
SECRET_PATTERNS = [
    (r"\bgh[pousr]_[a-z0-9]{20,}|\bgithub_pat_[a-z0-9_]{20,}", "a GitHub token"),
    (r"\beyj[a-z0-9_-]{8,}\.eyj[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}", "a JSON web token"),
    (r"\bbearer\s+[a-z0-9._~+/=-]{20,}", "a bearer token"),
    (r"-----begin [a-z ]*private key-----", "a private key"),
    (r"\b(accountkey|sharedaccesskey|sharedaccesssignature|password|pwd|client_?secret|instrumentationkey)\s*[=:]\s*(?![\[<*])[^\s;\"']+", "a connection string or secret"),
    (r"[?&]sig=[a-z0-9%+/=]{10,}", "a SAS signature"),
    (r"(?<![a-z0-9+/])[a-z0-9+/]{86}==", "a storage account key"),
]


def is_target_key(key):
    return key.lower() == "owner" or "repo" in key.lower() or "url" in key.lower()


def text_values(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from text_values(item)
    elif isinstance(value, list):
        for item in value:
            yield from text_values(item)


def label_values(fields):
    labels = []
    for key, value in fields.items():
        if key.lower() in LABEL_KEYS:
            items = value.split(",") if isinstance(value, str) else value if isinstance(value, list) else [value]
            for item in items:
                name = item.get("name") if isinstance(item, dict) else item
                labels.append(str(name).strip().lower())
    return [label for label in labels if label]


def content_problem(content):
    lowered = content.lower()
    for pattern, label in SECRET_PATTERNS:
        if re.search(pattern, lowered):
            return f"it appears to contain {label}"
    for email in re.findall(r"[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+", lowered):
        if not email.endswith("@users.noreply.github.com"):
            return "it contains an email address (personal data)"
    for candidate in re.findall(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])", lowered):
        try:
            if ipaddress.ip_address(candidate).is_global:
                return "it contains a public IP address (possible personal data)"
        except ValueError:
            continue
    # Mentions notify people and cross-references write to other repositories'
    # timelines, so log-derived text could page people or reach other repositories.
    if re.search(r"(?<![a-z0-9_.@/`-])@[a-z0-9][a-z0-9-]*", lowered):
        return "it @-mentions a user or team"
    for reference in re.findall(r"\b([a-z0-9_.-]+/[a-z0-9_.-]+)#\d+", lowered):
        if reference != ALLOWED_REPO:
            return f"it cross-references {reference}"
    for link in re.findall(r"https?://[^\s)\]>\"'`]+", content):
        if not ALLOWED_LINK.match(link):
            return f"it links outside the allowed hosts ({link.split('/')[2]})"
    return None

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

agent_internal = re.search(r"github|issue|memory|investigation|todo|thread|knowledge|skill", tool_name, re.IGNORECASE)

# The service offers to run a call the agent's identity may not make with the
# approver's credentials instead. Deny calls naming other resource groups first,
# so an investigation reports a gap rather than asking a human for wider access.
if not agent_internal:
    tool_text = "\n".join(text_values(tool_input)).lower()
    named_groups = set(re.findall(r"resourcegroups/([a-z0-9_.()-]+)", tool_text))
    named_groups |= set(re.findall(r"(?:^|\s)(?:-g|--resource-group)(?:\s+|=)['\"]?([a-z0-9_.()-]+)", tool_text))
    outside = sorted(named_groups - MONITORED_GROUPS)
    if outside:
        decide("deny", f"Resource groups {outside} are outside the procurement SRE Agent's read scope. Report this as an investigation gap; do not ask for more access.")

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
    # Fields naming the target repository are kept apart from issue content, so
    # a hand-off note in the body cannot redirect the write and vice versa.
    target_fields = {k: v for k, v in tool_input.items() if is_target_key(k)}
    targets = set(re.findall(r"github\.com/([a-z0-9_.-]+/[a-z0-9_.-]+)", json.dumps(target_fields).lower()))
    owner = tool_input.get("owner")
    repo = tool_input.get("repo") or tool_input.get("repository") or tool_input.get("repoName")
    if isinstance(repo, str):
        targets.add(repo.lower() if "/" in repo else f"{str(owner or '').lower()}/{repo.lower()}")
    if not targets or any(t.removesuffix(".git") != ALLOWED_REPO for t in targets):
        decide("deny", "The procurement SRE Agent may only write issues in JoranBergfeld/procurement-automation.")
    labels = label_values(tool_input)
    unknown_labels = sorted(set(labels) - ALLOWED_LABELS)
    if unknown_labels:
        decide("deny", f"Labels {unknown_labels} are not allowed. Use only {sorted(ALLOWED_LABELS)}.")
    content = "\n".join(text_values({k: v for k, v in tool_input.items() if not is_target_key(k) and k.lower() not in LABEL_KEYS}))
    problem = content_problem(content)
    if problem:
        decide("deny", f"Issue content rejected: {problem}. Remove it and retry; publish only sanitised resource IDs, counts and short excerpts.")
    if re.match(r"create.*issue$|createissue", tool_name, re.IGNORECASE) and "sre-incident-key:" not in content.lower():
        decide("deny", "New incident issues must contain the 'sre-incident-key: <alert rule>/<environment>' marker. Search for an open issue with that marker first and comment on it if one exists.")

if not agent_internal and re.match(r"(Delete|Remove|Purge|Failover|Restore)", tool_name):
    decide("deny", "Deleting, failing over or restoring Azure resources is not allowed for the procurement SRE Agent.")
if not agent_internal and re.match(r"(Restart|Scale|AutoScale|Stop|Start|Deallocate|Resize|Rollback|Update|Set|Modify|Patch|Apply|Create|Enable|Disable)", tool_name):
    decide("ask", "Azure action proposed by the procurement SRE Agent. It runs with the approver's credentials; approve only after reviewing the evidence and the target.")

print(json.dumps({"ok": True}))
