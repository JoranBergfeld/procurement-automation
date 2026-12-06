import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import { activeAssignment, supplierIdentity } from "./access.ts";

// Procurement reviewers decide the escalations that a blocked limit change or consequential action raises. This is
// their read-only officer-portal view of a case's limits against the system policy and of what was blocked. It
// reads the limit records as they are stored and changes nothing; only the officer can publish or amend limits.
type Row = Record<string, any>;

export function handleLimitsReview(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  authorizeCase?: (reference: string) => boolean,
): boolean {
  const route = /^\/officer\/cases\/([A-Za-z0-9-]+)\/limits-review$/.exec(url.pathname);
  if (!route) return false;
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
    return true;
  };
  const reference = route[1];
  const assigned = authorizeCase ? authorizeCase(reference) : assignedEntraCaseRole(db, user, reference, "Procurement.Reviewer");
  const permitted = assigned ?? (supplierIdentity(db, user)?.kind === "reviewer" &&
    activeAssignment(db, user, reference, "review-limits"));
  if (req.method !== "GET" || !permitted) return send(403, { status: "denied" });
  const version = db.prepare("SELECT * FROM case_limit_versions WHERE case_reference = ? ORDER BY version_number DESC LIMIT 1")
    .get(reference) as Row | undefined;
  const policy = version && db.prepare("SELECT * FROM system_limit_policies WHERE policy_version = ?").get(version.policy_version) as Row | undefined;
  const caseLimits = version ? JSON.parse(version.limits_json) as Record<string, number> : null;
  const systemLimits = policy ? JSON.parse(policy.limits_json) as Record<string, number> : null;
  const attempts = db.prepare(`SELECT id, action, status, reason, case_limits_version, requested_json, actor_id, escalation_id, created_at
    FROM case_limit_attempts WHERE case_reference = ? ORDER BY id`).all(reference) as Row[];
  const escalation = db.prepare("SELECT id, status, reason, responsible_role, blocking_scope FROM escalations WHERE id = ?");
  return send(200, {
    synthetic_only: true, read_only: true, case_id: reference,
    case_limits: version ? { version: version.version, status: version.status, policy_version: version.policy_version } : null,
    // The governing policy's own lists, so that a blocked action can be read against the policy that blocked it.
    system_policy: policy ? { version: policy.policy_version, prohibited_actions: JSON.parse(policy.prohibited_actions_json) as string[],
      indeterminate_actions: JSON.parse(policy.indeterminate_actions_json) as string[] } : null,
    effective_limits: caseLimits && systemLimits ? Object.fromEntries(Object.keys(caseLimits).flatMap((name) =>
      [[name, caseLimits[name]], [`system_${name}`, systemLimits[name]]])) : null,
    blocked_attempts: attempts.map((attempt) => {
      const raised = attempt.escalation_id ? escalation.get(attempt.escalation_id) as Row | undefined : undefined;
      return {
        attempt_id: attempt.id, action: attempt.action, status: attempt.status, reason: attempt.reason,
        // The version in force at the attempt, and the version the request itself named when it named one.
        case_limits_version: attempt.case_limits_version,
        requested_case_limits_version: (JSON.parse(attempt.requested_json) as Row | null)?.case_limits_version ?? null,
        attempted_by: attempt.actor_id, created_at: attempt.created_at,
        escalation: raised ? { ...raised, blocking_scope: JSON.parse(raised.blocking_scope) as string[] } : null,
      };
    }),
  });
}
