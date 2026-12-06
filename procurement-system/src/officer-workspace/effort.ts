// Explicit, self-declared active effort. Hours are never derived from timestamps or agent run durations.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, supplierIdentity } from "./access.ts";
import type { DeclaredEffort } from "./kpis.ts";

export const effortSource = "explicit self-declared report in the workspace";

const observedEffortEnabled = () => process.env.OBSERVED_EFFORT_ENABLED === "true";

// Matches the 12-month retention stated in observedEffortNotice; runs whether or not capture is enabled.
export function applyObservedEffortRetention(db: DatabaseSync, now = new Date()): number {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 12);
  return Number(db.prepare("DELETE FROM observed_effort WHERE recorded_at < ?").run(cutoff.toISOString()).changes);
}

export function initEffort(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS effort_reports (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL, subject TEXT NOT NULL,
      hours REAL NOT NULL CHECK (hours >= 0), kind TEXT NOT NULL CHECK (kind IN ('measured', 'stubbed-estimate')),
      activity TEXT NOT NULL, source TEXT NOT NULL, actor TEXT NOT NULL,
      supersedes TEXT REFERENCES effort_reports(id), recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS effort_completeness (
      case_reference TEXT NOT NULL, subject TEXT NOT NULL,
      declared_by TEXT NOT NULL, declared_at TEXT NOT NULL, PRIMARY KEY (case_reference, subject)
    );
    CREATE TABLE IF NOT EXISTS observed_effort (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL, subject TEXT NOT NULL, actor TEXT NOT NULL,
      activity TEXT NOT NULL, response_reference TEXT,
      active_seconds INTEGER NOT NULL CHECK (active_seconds BETWEEN 1 AND 60), recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS observed_effort_case_subject ON observed_effort (case_reference, subject, recorded_at);
    CREATE TABLE IF NOT EXISTS reporting_datasets (
      id TEXT PRIMARY KEY, source_kind TEXT NOT NULL CHECK (source_kind IN ('synthetic', 'operational')),
      description TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reporting_dataset_cases (
      dataset_id TEXT NOT NULL REFERENCES reporting_datasets(id),
      case_reference TEXT NOT NULL REFERENCES cases(reference),
      PRIMARY KEY (dataset_id, case_reference)
    );
    CREATE TABLE IF NOT EXISTS reporting_dataset_unavailable_items (
      dataset_id TEXT NOT NULL REFERENCES reporting_datasets(id), item_reference TEXT NOT NULL,
      workflow TEXT, unit_type TEXT, reason TEXT NOT NULL, recorded_at TEXT NOT NULL,
      PRIMARY KEY (dataset_id, item_reference)
    );
    CREATE TABLE IF NOT EXISTS reporting_response_observations (
      case_reference TEXT NOT NULL REFERENCES cases(reference), subject TEXT NOT NULL,
      started_at TEXT NOT NULL, submitted_at TEXT, recorded_at TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (case_reference, subject)
    );
    -- Recorded measurement facts. Without them, initiation is the case creation, publication applicability is
    -- inferred only from a recorded publication, and the started-response population is not known to be complete.
    CREATE TABLE IF NOT EXISTS case_initiation_unobserved (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), basis TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_publication_applicability (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), applicable INTEGER NOT NULL CHECK (applicable IN (0, 1)),
      basis TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_response_population (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), complete_at TEXT NOT NULL,
      basis TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
  `);
}

export type CaseMeasurementFact =
  | { kind: "initiation-unobserved"; caseReference: string; basis: string; actor: string; recordedAt: string }
  | { kind: "publication-applicability"; caseReference: string; applicable: boolean; basis: string; actor: string; recordedAt: string }
  | { kind: "response-population-complete"; caseReference: string; completeAt: string; basis: string; actor: string; recordedAt: string };

/** Records a measurement fact once; an existing fact for the case is never overwritten. */
export function recordCaseMeasurementFact(db: DatabaseSync, fact: CaseMeasurementFact): boolean {
  if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(fact.caseReference) || !fact.basis.trim() || !fact.actor.trim())
    return false;
  const result = fact.kind === "initiation-unobserved"
    ? db.prepare("INSERT OR IGNORE INTO case_initiation_unobserved VALUES (?, ?, ?, ?)")
      .run(fact.caseReference, fact.basis, fact.actor, fact.recordedAt)
    : fact.kind === "publication-applicability"
      ? db.prepare("INSERT OR IGNORE INTO case_publication_applicability VALUES (?, ?, ?, ?, ?)")
        .run(fact.caseReference, fact.applicable ? 1 : 0, fact.basis, fact.actor, fact.recordedAt)
      : db.prepare("INSERT OR IGNORE INTO case_response_population VALUES (?, ?, ?, ?, ?)")
        .run(fact.caseReference, fact.completeAt, fact.basis, fact.actor, fact.recordedAt);
  return result.changes > 0;
}

export type ReportingPermission = "reporting-kpis" | "reporting-outcomes" | "reporting-business-case" |
  "reporting-audit" | "reporting-records" | "reporting-register-writer";

export function reportingPermission(db: DatabaseSync, identity: string, permission: ReportingPermission, reference?: string): boolean {
  if (reference === undefined) {
    return !!db.prepare(`SELECT 1 FROM workspace_case_permissions
      WHERE identity = ? AND permission = ? AND status = 'active' LIMIT 1`).get(identity, permission);
  }
  const row = db.prepare(`SELECT status FROM workspace_case_permissions
    WHERE identity = ? AND permission = ? AND case_reference IN (?, '*')
    ORDER BY CASE WHEN case_reference = ? THEN 0 ELSE 1 END LIMIT 1`).get(identity, permission, reference, reference);
  return row?.status === "active";
}

export type EffortPromptLabels = {
  title: string; question: string; hours: string; submit: string; saved: string; failed: string;
};

const escape = (value: string) => value.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function effortPrompt(
  caseReference: string, subject: string, activity: string, labels: EffortPromptLabels,
): string {
  return `<section class="card" data-effort-prompt><h2>${escape(labels.title)}</h2>
    <p>${escape(labels.question)}</p><form action="/measurement/effort" method="post">
    <input type="hidden" name="case" value="${escape(caseReference)}">
    <input type="hidden" name="subject" value="${escape(subject)}">
    <input type="hidden" name="activity" value="${escape(activity)}">
    <input type="hidden" name="kind" value="measured"><input type="hidden" name="complete" value="1">
    <label>${escape(labels.hours)} <input name="hours" type="number" min="0" max="1000" step="0.25" required></label>
    <button type="submit">${escape(labels.submit)}</button></form>
    <p role="status" aria-live="polite" data-effort-status data-saved="${escape(labels.saved)}" data-failed="${escape(labels.failed)}"></p></section>`;
}

export const effortSubmissionScript = `<script>
document.querySelectorAll("[data-effort-prompt] form").forEach((form) => form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = form.closest("[data-effort-prompt]").querySelector("[data-effort-status]");
  try {
    const response = await fetch(form.action, { method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(new FormData(form)) });
    if (!response.ok) { status.textContent = status.dataset.failed + " (HTTP " + response.status + ")."; return; }
    form.closest("[data-effort-prompt]").querySelector("form").hidden = true;
    status.textContent = status.dataset.saved;
  } catch {
    status.textContent = status.dataset.failed + " Check the connection and try again.";
  }
}));
</script>`;

export const observedEffortNotice = {
  en: {
    title: "Privacy notice: active time measurement",
    paragraphs: [
      "Controller: the public authority responsible for this procurement. Purpose: measuring how much active work procurement cases take for buyers and suppliers, so the service and its business case can be evaluated.",
      "Lawful basis: GDPR Article 6(1)(e), a task carried out in the public interest in organising public procurement. This is not consent, and declining does not affect your case.",
      "What is recorded: your user identifier, case, activity, supplier response version, active seconds and time. Time counts only while this page is visible, focused and recently used (60-second idle cutoff), in intervals of at most 60 seconds. Keystrokes, page content and other applications are not recorded.",
      "Use: results are reported in aggregate and are not used to assess individual performance or for disciplinary decisions. Your own effort reports remain separate.",
      "Retention: 12 months from recording, then deleted from the workspace's live records. Copies in backups, audit history and exported evaluation evidence follow their own retention.",
      "Your rights: you may request access, rectification, erasure or restriction, and you may object to this processing by contacting the controller. You may complain to the Estonian Data Protection Inspectorate (Andmekaitse Inspektsioon).",
      "This notice is based on assumptions recorded in place of a data protection officer or legal review. It is not an approval.",
    ],
  },
  et: {
    title: "Privaatsusteave: aktiivse aja mõõtmine",
    paragraphs: [
      "Vastutav töötleja: selle hanke eest vastutav avaliku sektori asutus. Eesmärk: mõõta, kui palju aktiivset tööd hankemenetlused ostjatelt ja pakkujatelt nõuavad, et teenust ja selle tasuvust hinnata.",
      "Õiguslik alus: isikuandmete kaitse üldmääruse artikli 6 lõike 1 punkt e, avalikes huvides täidetav ülesanne riigihangete korraldamisel. See ei ole nõusolek ja keeldumine ei mõjuta teie menetlust.",
      "Mida salvestatakse: teie kasutajatunnus, menetlus, tegevus, pakkumuse versioon, aktiivsed sekundid ja aeg. Aega arvestatakse ainult siis, kui see leht on nähtav, fookuses ja hiljuti kasutatud (60 sekundi tegevusetuse piir), kuni 60-sekundiliste vahemikena. Klahvivajutusi, lehe sisu ega teisi rakendusi ei salvestata.",
      "Kasutamine: tulemused esitatakse koondatult ning neid ei kasutata isiku töö hindamiseks ega distsiplinaarotsusteks. Teie enda esitatud töömahu andmed jäävad eraldi.",
      "Säilitamine: 12 kuud salvestamisest, seejärel kustutatakse need töökeskkonna kehtivatest andmetest. Varukoopiate, auditiajaloo ja eksporditud hindamistõendite koopiaid säilitatakse nende endi tähtaegade järgi.",
      "Teie õigused: võite taotleda andmetega tutvumist, parandamist, kustutamist või töötlemise piiramist ning esitada vastuväite, võttes ühendust vastutava töötlejaga. Kaebuse võite esitada Andmekaitse Inspektsioonile.",
      "See teave põhineb eeldustel, mis on kirja pandud andmekaitsespetsialisti või õigusliku hinnangu asemel. See ei ole kinnitus.",
    ],
  },
} as const;

export function observedEffortTracking(
  caseReference: string, activity: string, responseReference?: string, language: "en" | "et" = "en",
): string {
  if (!observedEffortEnabled()) return "";
  const notice = observedEffortNotice[language];
  return `<aside class="card" data-observed-effort-tracker data-case="${escape(caseReference)}"
    data-activity="${escape(activity)}"${responseReference ? ` data-response="${escape(responseReference)}"` : ""}>
    <section data-observed-effort-notice aria-label="${escape(notice.title)}"><h2>${escape(notice.title)}</h2>
    ${notice.paragraphs.map((text) => `<p>${escape(text)}</p>`).join("")}</section>
    <p role="status" aria-live="polite" data-tracking-status></p></aside>
    <script>
    (() => {
      const surface = document.currentScript.previousElementSibling;
      const idleLimit = 60000;
      let sampledAt = performance.now();
      let lastActivity = sampledAt;
      let pendingMs = 0;
      let focused = document.visibilityState === "visible" && document.hasFocus();
      const status = surface.querySelector("[data-tracking-status]");
      const account = (now) => {
        if (focused) pendingMs += Math.max(0, Math.min(now, lastActivity + idleLimit) - sampledAt);
        sampledAt = now;
      };
      const send = async (seconds) => {
        const fields = new URLSearchParams({
          event_id: crypto.randomUUID(), case: surface.dataset.case, activity: surface.dataset.activity,
          active_seconds: String(seconds),
        });
        if (surface.dataset.response) fields.set("response_reference", surface.dataset.response);
        try {
          const response = await fetch("/measurement/observed-effort", {
            method: "POST", credentials: "same-origin", keepalive: true,
            headers: { "content-type": "application/x-www-form-urlencoded" }, body: fields,
          });
          if (!response.ok) status.textContent = "Active time could not be saved (HTTP " + response.status + ").";
        } catch {
          status.textContent = "Active time could not be saved. Check the connection and reload this page.";
        }
      };
      const flush = () => {
        account(performance.now());
        const seconds = Math.min(60, Math.floor(pendingMs / 1000));
        if (seconds > 0) { pendingMs -= seconds * 1000; void send(seconds); }
      };
      const activity = () => {
        const now = performance.now();
        account(now);
        lastActivity = now;
      };
      const setFocus = (value) => {
        const now = performance.now();
        account(now);
        focused = value && document.visibilityState === "visible";
        sampledAt = now;
        if (focused) lastActivity = now;
      };
      for (const event of ["pointerdown", "pointermove", "keydown", "input", "scroll", "touchstart"])
        document.addEventListener(event, activity, { passive: true });
      document.addEventListener("visibilitychange", () => setFocus(document.visibilityState === "visible" && document.hasFocus()));
      window.addEventListener("focus", () => setFocus(true));
      window.addEventListener("blur", () => setFocus(false));
      window.addEventListener("pagehide", flush);
      setInterval(flush, 30000);
    })();
    </script>`;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

export async function handleEffort(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  roles: { officer: boolean; reader: (reference: string) => boolean; mayViewCase: (reference: string) => boolean },
): Promise<boolean> {
  const person = supplierIdentity(db, user);
  const officer = roles.officer || person?.kind === "officer";
  if (url.pathname === "/measurement/observed-effort") {
    if (!observedEffortEnabled()) { json(res, 403, { status: "observed-effort-disabled" }); return true; }
    if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
    const values = await form(req);
    const reference = values.get("case") ?? "", activity = values.get("activity") ?? "";
    const eventId = values.get("event_id") ?? "", seconds = Number(values.get("active_seconds"));
    const subject = person?.kind === "representative" ? person.organisation : officer && roles.mayViewCase(reference) ? "buyer" : "";
    const responseReference = values.get("response_reference") || null;
    const supplierAllowed = person?.kind === "representative" &&
      authorization(db, user, reference, "view-case") === "allowed";
    if (!subject || (subject !== "buyer" && !supplierAllowed)) { json(res, 403, { status: "denied" }); return true; }
    if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) {
      json(res, 404, { status: "unknown-case" }); return true;
    }
    const validActivity = subject === "buyer" ? ["case-review", "award-review"].includes(activity)
      : activity === "response-preparation";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId) ||
      !validActivity || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 60 ||
      (subject === "buyer" ? responseReference !== null :
        !responseReference || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(responseReference))) {
      json(res, 400, { status: "invalid-observation" }); return true;
    }
    const recordedAt = new Date().toISOString();
    const inserted = db.prepare(`INSERT OR IGNORE INTO observed_effort
      (id, case_reference, subject, actor, activity, response_reference, active_seconds, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(eventId, reference, subject, user, activity, responseReference, seconds, recordedAt);
    if (!inserted.changes) {
      const previous = db.prepare("SELECT case_reference, subject, actor, activity, response_reference, active_seconds FROM observed_effort WHERE id = ?")
        .get(eventId);
      if (!previous || previous.case_reference !== reference || previous.subject !== subject || previous.actor !== user ||
        previous.activity !== activity || previous.response_reference !== responseReference || previous.active_seconds !== seconds) {
        json(res, 409, { status: "event-id-conflict" }); return true;
      }
      json(res, 200, { status: "recorded", duplicate: true, id: eventId }); return true;
    }
    json(res, 201, { status: "recorded", id: eventId, case: reference, subject, activity,
      responseReference, activeSeconds: seconds, recordedAt });
    return true;
  }
  if (url.pathname !== "/measurement/effort") return false;
  if (req.method === "GET") {
    const reference = url.searchParams.get("case") ?? "";
    if (!(officer && roles.mayViewCase(reference)) && !roles.reader(reference)) { json(res, 403, { status: "denied" }); return true; }
    const rows = db.prepare(`SELECT r.*, EXISTS (SELECT 1 FROM effort_reports s WHERE s.supersedes = r.id) AS replaced
      FROM effort_reports r WHERE r.case_reference = ? ORDER BY r.rowid`).all(reference);
    const observed = db.prepare(`SELECT case_reference, subject, actor, activity, response_reference, active_seconds, recorded_at
      FROM observed_effort WHERE case_reference = ? ORDER BY rowid`).all(reference);
    json(res, 200, {
      case: reference, scope: "workspace-records",
      reports: rows.map((r) => ({ id: r.id, subject: r.subject, hours: r.hours, kind: r.kind, activity: r.activity,
        source: r.source, actor: r.actor, supersedes: r.supersedes, recordedAt: r.recorded_at, active: !r.replaced })),
      observed: observed.map((r) => ({ case: r.case_reference, subject: r.subject, actor: r.actor, activity: r.activity,
        responseReference: r.response_reference, activeSeconds: r.active_seconds, recordedAt: r.recorded_at })),
      complete: db.prepare("SELECT subject, declared_by, declared_at FROM effort_completeness WHERE case_reference = ? ORDER BY subject")
        .all(reference).map((c) => ({ subject: c.subject, declaredBy: c.declared_by, declaredAt: c.declared_at })),
    });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  const values = await form(req);
  const reference = values.get("case") ?? "", subject = values.get("subject") ?? "";
  const hours = Number(values.get("hours")), kind = values.get("kind") ?? "", activity = values.get("activity")?.trim() ?? "";
  const supersedes = values.get("supersedes") || null;
  // Only the human side that did the work may declare it: officers for the buyer, representatives for their own organisation.
  const allowed = subject === "buyer" ? officer && roles.mayViewCase(reference)
    : person?.kind === "representative" && person.organisation === subject &&
      authorization(db, user, reference, "view-case") === "allowed";
  if (!allowed) { json(res, 403, { status: "denied" }); return true; }
  if (values.get("hours") === null || values.get("hours")!.trim() === "" || !Number.isFinite(hours) || hours < 0 ||
    !["measured", "stubbed-estimate"].includes(kind) || !activity) {
    json(res, 400, { status: "invalid", reason: "hours >= 0, kind measured|stubbed-estimate and an activity are required" }); return true;
  }
  if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) {
    json(res, 404, { status: "unknown-case" }); return true;
  }
  if (supersedes) {
    const prior = db.prepare("SELECT case_reference, subject FROM effort_reports WHERE id = ?").get(supersedes);
    if (!prior || prior.case_reference !== reference || prior.subject !== subject ||
      db.prepare("SELECT 1 FROM effort_reports WHERE supersedes = ?").get(supersedes)) {
      json(res, 409, { status: "correction-not-permitted" }); return true;
    }
  }
  const id = randomUUID(), now = new Date().toISOString();
  db.prepare(`INSERT INTO effort_reports (id, case_reference, subject, hours, kind, activity, source, actor, supersedes, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, reference, subject, hours, kind, activity, effortSource, user, supersedes, now);
  if (values.get("complete") === "1") {
    db.prepare(`INSERT INTO effort_completeness VALUES (?, ?, ?, ?)
      ON CONFLICT(case_reference, subject) DO NOTHING`).run(reference, subject, user, now);
  }
  json(res, 201, { id, case: reference, subject, hours, kind, recordedAt: now, complete: values.get("complete") === "1" });
  return true;
}

export function declaredEffort(db: DatabaseSync, cases: string[]) {
  const marks = cases.map(() => "?").join(",");
  const reports: DeclaredEffort[] = db.prepare(`SELECT * FROM effort_reports WHERE case_reference IN (${marks}) ORDER BY rowid`).all(...cases)
    .map((r) => ({ id: String(r.id), caseReference: String(r.case_reference), subject: String(r.subject), hours: Number(r.hours),
      kind: r.kind as DeclaredEffort["kind"], source: `${r.source}; activity: ${r.activity}; declared by ${r.actor}`,
      recordedAt: String(r.recorded_at), supersedes: r.supersedes === null ? null : String(r.supersedes) }));
  const complete = db.prepare(`SELECT case_reference, subject, declared_at FROM effort_completeness WHERE case_reference IN (${marks})`).all(...cases)
    .map((c) => ({ caseReference: String(c.case_reference), subject: String(c.subject), declaredAt: String(c.declared_at) }));
  return { reports, complete };
}