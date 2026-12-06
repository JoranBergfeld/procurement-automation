import json
import pathlib
import subprocess
import sys
import unittest

HOOK = pathlib.Path(__file__).with_name("guard-tool-use.py")


def decision(tool_name, tool_input):
    result = subprocess.run(
        [sys.executable, str(HOOK)],
        input=json.dumps({"tool_name": tool_name, "tool_input": tool_input}),
        capture_output=True, text=True, check=True,
    )
    output = json.loads(result.stdout)
    return output.get("hookSpecificOutput", {}).get("permissionDecision", "allow")


class GuardToolUseTest(unittest.TestCase):
    def test_azure_writes_need_approval(self):
        self.assertEqual(decision("RunAzCliWriteCommands", {"command": "az containerapp revision restart -n a -g b"}), "ask")
        self.assertEqual(decision("RestartContainerApp", {"appResourceId": "/subscriptions/x"}), "ask")

    def test_destructive_azure_writes_are_denied(self):
        self.assertEqual(decision("RunAzCliWriteCommands", {"command": "az group delete -n rg"}), "deny")
        self.assertEqual(decision("RunAzCliWriteCommands", {"command": "az role assignment create --role Owner"}), "deny")
        self.assertEqual(decision("DeleteContainerApp", {"appResourceId": "/subscriptions/x"}), "deny")

    def test_issue_writes_are_limited_to_this_repository(self):
        self.assertEqual(decision("CreateGithubIssue", {"owner": "JoranBergfeld", "repo": "procurement-automation"}), "allow")
        self.assertEqual(decision("CreateGithubIssueComment", {"repoUrl": "https://github.com/JoranBergfeld/procurement-automation"}), "allow")
        self.assertEqual(decision("CreateGithubIssue", {"owner": "JoranBergfeld", "repo": "my-azure-landing-zone"}), "deny")
        self.assertEqual(decision("CreateGithubIssue", {"title": "no repository"}), "deny")
        self.assertEqual(decision("UpdateGithubIssue", {"repo": "JoranBergfeld/procurement-automation", "state": "closed"}), "deny")

    def test_code_and_workflow_changes_are_denied(self):
        self.assertEqual(decision("CreatePullRequest", {"repo": "JoranBergfeld/procurement-automation"}), "deny")
        self.assertEqual(decision("RunGithubWorkflowDispatch", {"repo": "JoranBergfeld/procurement-automation"}), "deny")

    def test_reads_are_allowed(self):
        self.assertEqual(decision("RunAzCliReadCommands", {"command": "az group list"}), "allow")
        self.assertEqual(decision("FetchGithubIssues", {"repo": "JoranBergfeld/procurement-automation"}), "allow")


if __name__ == "__main__":
    unittest.main()
