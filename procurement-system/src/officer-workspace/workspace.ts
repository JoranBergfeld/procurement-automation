import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  activeAssignment, authorization, partitionedSupplierIdentity, recordScopedOfferView, supplierIdentity,
  type PartitionedSupplierAccess,
} from "./access.ts";
import { completeOfferAction, offerConfirmationPolicy, recordOfferAction } from "./offers.ts";
import { recordResponseSme, supplierSme } from "./product-data.ts";
import { effortPrompt, effortSubmissionScript, observedEffortTracking } from "./effort.ts";

// The portal's secondary-confirmation boundary is a local simulator only; it never receives a real geo-secondary
// receipt. SYNTHETIC_SECONDARY_CONFIRMATION=late or missing simulates a confirmation that misses the timeout.
function simulatedSecondaryConfirmation(): string {
  const mode = process.env.SYNTHETIC_SECONDARY_CONFIRMATION ?? "positive";
  return ["positive", "late"].includes(mode) ? mode : "missing";
}

type Locale = "et" | "en";
type Permissions = { view: boolean; edit: boolean; approve: boolean };
type Row = Record<string, any>;

const words = {
  et: {
    name: "Hangete ülevaatekeskus", local: "Kohalik näidis fiktiivsete andmetega, mitte tegelik hange.",
    skip: "Liigu põhisisu juurde", nav: "Põhinavigatsioon", cases: "Hanked", queue: "Ühine otsuste järjekord",
    supplier: "Minu pakkumused", officer: "Hankija töölaud",
    assigned: "Määratud hanked", need: "Vajadus", requirements: "Nõuded", version: "Versioon", quantity: "Kogus",
    status: "Olek", draft: "Mustand", approved: "Kinnitatud", correct: "Paranda kogust",
    save: "Salvesta uus versioon", approve: "Kinnita see versioon", back: "Tagasi nimekirja",
    offers: "Määratud hangete pakkumuste mustandid", offer: "Pakkumuse ülevaade", content: "Sisu", amount: "Summa",
    disclaimer: "Allkirjastamine on simuleeritud ja mittekrüptograafiline. Õiguslikult kehtetu. Allkirjastamine üksi pakkumust ei esita.",
    sign: "Simuleeri selle versiooni allkirjastamist", signed: "Allkirjastamine simuleeritud",
    confirmationNotice: "Teisene geograafiline kinnitus on simuleeritud ja ei tõenda tegelikku piirkondlikku püsivust.",
    confirmationNoticeGeo: "Esitamine kinnitatakse alles pärast seda, kui teisene piirkondlik andmehoidla on selle kinnitanud. Andmed on sünteetilised; see ei anna õiguslikku kindlust.",
    confirmationNoticeSingle: "Selles ühe piirkonna keskkonnas puudub teisene piirkondlik kinnitus; kinnitus ei tõenda piirkondlikku püsivust.",
    pendingConfirmation: "Ootab teisese piirkonna kinnitust",
    evidence: "Lisatavad tõendid", unavailable: "kättesaamatu", submit: "Esita pakkumus",
    submission: "Esitamise tulemus", accepted: "Vastu võetud",
    retryable: "Ebaõnnestus: teisene kinnitus ei saabunud tähtaja jooksul. Proovi uuesti uue toiminguna.",
    rejected: "Tagasi lükatud", notSigned: "Esitada saab ainult selle täpse versiooni simuleeritud allkirjaga. Ava pakkumus uuesti.",
    denied: "Ligipääs puudub", missing: "Andmeid ei leitud", conflict: "Versioon on muutunud või ei ole enam mustand. Ava pakkumus uuesti.",
    changed: "Nõudeid on vahepeal muudetud. Sinu toimingut ei tehtud.", published: "Nõuded on avaldatud ja lukus. Neid ei saa siin muuta.",
    alreadyApproved: "See versioon on juba kinnitatud.",
    invalidQuantity: "Kogus peab olema positiivne täisarv.",
    return: "Tagasi töölauda", openCurrent: "Ava kehtiv versioon", empty: "Määratud kirjeid ei ole.", languageLabel: "Vali tööruumi keel",
    welcome: "Vali fiktiivne kasutaja", officerLogin: "Sisene hankijana", supplierLogin: "Sisene pakkujana",
    smeTitle: "Organisatsiooni VKE staatus", smeNote: "Organisatsiooni enda deklaratsioon, mitte registri kinnitus.",
    smeResponse: "Kinnita VKE staatus selle pakkumuse jaoks", smeChoose: "Vali staatus",
    smeYes: "Jah", smeNo: "Ei", smeUnknown: "Teadmata", smeSave: "Salvesta VKE deklaratsioon",
    smeInvalid: "Vali kehtiv VKE staatus.", smeConflict: "Selle toimingu VKE kinnitus on juba salvestatud.",
    effortTitle: "Pakkuja tööaja eneseraport", effortQuestion: "Kui palju aega kulus selle vastuse ettevalmistamiseks?",
    effortHours: "Tunnid", effortSubmit: "Salvesta eneseraport", effortSaved: "Aitäh. Eneseraport salvestati.", effortFailed: "Eneseraportit ei salvestatud.",
    reviews: "Vaidlustuste register",
  },
  en: {
    name: "Procurement review centre", local: "Local demonstration with fictional data, not a real procurement.",
    skip: "Skip to main content", nav: "Main navigation", cases: "Cases", queue: "Shared decision queue",
    supplier: "My offers", officer: "Officer workspace",
    assigned: "Assigned cases", need: "Need", requirements: "Requirements", version: "Version", quantity: "Quantity",
    status: "Status", draft: "Draft", approved: "Approved", correct: "Correct quantity",
    save: "Save new version", approve: "Approve this version", back: "Back to list",
    offers: "Draft offers for assigned tenders", offer: "Review offer", content: "Content", amount: "Amount",
    disclaimer: "Signing is simulated and non-cryptographic. Legally invalid. Signing alone does not submit the offer.",
    sign: "Simulate signing this version", signed: "Signing simulated",
    confirmationNotice: "Secondary geo-confirmation is simulated and is not proof of actual regional durability.",
    confirmationNoticeGeo: "A submission is acknowledged only after the geo-secondary datastore confirms it. The data is synthetic; this is not legal assurance.",
    confirmationNoticeSingle: "This single-region environment has no geo-secondary confirmation; an acknowledgement is not proof of regional durability.",
    pendingConfirmation: "Awaiting geo-secondary confirmation",
    evidence: "Evidence to include", unavailable: "not accessible", submit: "Submit offer",
    submission: "Submission outcome", accepted: "Accepted",
    retryable: "Failed: secondary confirmation did not arrive within the timeout. Retry as a new action.",
    rejected: "Rejected", notSigned: "Only this exact version with its simulated signature can be submitted. Open the offer again.",
    denied: "Access denied", missing: "Not found", conflict: "The version has changed or is no longer a draft. Open the offer again.",
    changed: "The requirements were changed in the meantime. Your action was not carried out.",
    published: "The requirements are published and locked. They cannot be changed here.", alreadyApproved: "This version is already approved.",
    invalidQuantity: "Quantity must be a positive whole number.",
    return: "Back to workspace", openCurrent: "Open the current version", empty: "No assigned records.", languageLabel: "Choose workspace language",
    welcome: "Choose a fictional user", officerLogin: "Enter as officer", supplierLogin: "Enter as supplier",
    smeTitle: "Organisation SME status", smeNote: "Self-declared by the organisation; not a register determination.",
    smeResponse: "Reconfirm SME status for this offer", smeChoose: "Choose a status",
    smeYes: "Yes", smeNo: "No", smeUnknown: "Unknown", smeSave: "Save SME declaration",
    smeInvalid: "Choose a valid SME status.", smeConflict: "SME confirmation for this action has already been recorded.",
    effortTitle: "Supplier effort self-report", effortQuestion: "How much time did you spend preparing this response?",
    effortHours: "Hours", effortSubmit: "Save self-report", effortSaved: "Thank you. The self-report was saved.", effortFailed: "The self-report was not saved.",
    reviews: "Review-application register",
  },
} as const;

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function locale(req: IncomingMessage): Locale {
  return req.headers.cookie?.split(";").map((part) => part.trim()).includes("workspace_locale=en") ? "en" : "et";
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

// A page reached straight after a successful action puts keyboard focus on its outcome, so the outcome is where a
// keyboard or screen-reader user starts. The redirect carries a one-time marker that the next page uses up, so the
// address stays the same and an ordinary visit or a refresh leaves focus alone.
const FOCUSED = ' tabindex="-1" autofocus';
const OUTCOME = /(?:^|;\s*)workspace_outcome=([a-z]+)/;
/** The cookie that tells the next workspace page which successful action it follows. */
export const outcomeCookie = (outcome: "saved" | "approved" | "signed") => `workspace_outcome=${outcome}; SameSite=Strict; Path=/; Max-Age=60`;
function focusOutcome(req: IncomingMessage, ...outcomes: string[]): string {
  return outcomes.includes(OUTCOME.exec(req.headers.cookie ?? "")?.[1] ?? "") ? FOCUSED : "";
}

function redirect(res: ServerResponse, path: string): void {
  res.writeHead(303, { location: path }); res.end();
}

// `back` is where the language selector returns to. A refused POST has no page of its own, so its caller names one.
type EffortTracking = { caseReference: string; activity: string; responseReference?: string };
export function page(req: IncomingMessage, res: ServerResponse, status: number, title: string, content: string,
  role: "officer" | "supplier" | "visitor", back?: string, tracking?: EffortTracking): void {
  const lang = locale(req), t = words[lang];
  const path = back ?? (req.method === "GET" ? new URL(req.url ?? "/", "http://localhost").pathname : "/workspace");
  // Someone who has not entered in a role is offered only the way back to the start, never a page that would refuse them.
  const start = `<a href="/workspace">${t.welcome}</a>`;
  const nav = role === "officer" ? `<a href="/workspace/officer">${t.cases}</a>${start}`
    : role === "supplier" ? `<a href="/workspace/supplier">${t.supplier}</a>${start}` : start;
  const effortTracking = tracking ? observedEffortTracking(tracking.caseReference, tracking.activity,
    tracking.responseReference, lang) : "";
  const promptScript = tracking && content.includes("data-effort-prompt") ? effortSubmissionScript : "";
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    ...(OUTCOME.test(req.headers.cookie ?? "") ? { "set-cookie": "workspace_outcome=; SameSite=Strict; Path=/; Max-Age=0" } : {}) });
  res.end(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escape(title)} — ${t.name}</title><style>
    *{box-sizing:border-box}body{margin:0;color:#172e44;background:#f2f5f8;font:1rem/1.5 system-ui,sans-serif}
    header{background:#fff;border-bottom:4px solid #005aa3}header>div,main{max-width:70rem;margin:auto;padding:1rem}
    nav{display:flex;flex-wrap:wrap;gap:1rem}a{color:#005aa3}main{background:white;min-height:70vh}h1,h2{line-height:1.2}
    .card{border:1px solid #aebdca;border-left:4px solid #005aa3;padding:1rem;margin:1rem 0;overflow-wrap:anywhere}
    label{display:block;font-weight:600}input,select,button{font:inherit;padding:.5rem;max-width:100%}button{background:#005aa3;color:white;border:2px solid #005aa3;cursor:pointer}
    form{margin:1rem 0} :focus-visible{outline:3px solid #ffb81c;outline-offset:3px}
    .skip{display:inline-block;padding:.25rem} .language{display:flex;gap:.5rem;align-items:end;flex-wrap:wrap}
    .language button[aria-current]{background:#fff;color:#005aa3}
    </style></head><body><a class="skip" href="#main">${t.skip}</a><header><div><strong>${t.name}</strong><p>${t.local}</p>
    <nav aria-label="${t.nav}">${nav}</nav><form class="language" method="post" action="/workspace/language" aria-label="${t.languageLabel}">
    <input type="hidden" name="return" value="${escape(path)}">
    <button name="language" value="et" lang="et"${lang === "et" ? ' aria-current="true"' : ""}>Eesti</button>
    <button name="language" value="en" lang="en"${lang === "en" ? ' aria-current="true"' : ""}>English</button></form></div></header><main id="main" tabindex="-1"><h1>${escape(title)}</h1>${content}</main>
    ${effortTracking}${promptScript}</body></html>`);
}

/** `reason` says why a requirements action was refused with a conflict, so the page can name that one reason. */
export function officerError(
  req: IncomingMessage, res: ServerResponse, status: number, reference: string, reason: "changed" | "published" | "alreadyApproved" = "changed",
): void {
  const t = words[locale(req)];
  page(req, res, status, status === 403 ? t.denied : status === 400 ? t.invalidQuantity : t[reason],
    `<p><a href="/workspace/officer/${escape(reference)}">${status === 403 ? t.return : t.openCurrent}</a></p>`, "officer", `/workspace/officer/${reference}`);
}

function hash(offer: Row): string {
  return createHash("sha256").update(JSON.stringify([offer.offer_version, offer.content, offer.amount_eur])).digest("hex");
}

export function initWorkspace(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(workspace_signatures)").all() as Row[];
  // Signatures belong to the signing actor; older databases keyed them per organisation only.
  const legacy = columns.length > 0 && !columns.some((c) => c.name === "actor" && Number(c.pk) > 0);
  if (legacy) {
    db.exec("ALTER TABLE workspace_signatures RENAME TO workspace_signatures_legacy");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_signatures (
    tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, offer_version TEXT NOT NULL,
    content_hash TEXT NOT NULL, actor TEXT NOT NULL, mode TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (tender_id, supplier_org, offer_version, content_hash, actor)
  )`);
  if (legacy) {
    db.exec(`INSERT INTO workspace_signatures SELECT tender_id, supplier_org, offer_version, content_hash, actor, mode, created_at
      FROM workspace_signatures_legacy; DROP TABLE workspace_signatures_legacy;`);
  }
}

export type OfficerQueueEntry = { reference: string; createdAt: string; pending: boolean };

export function officerQueueEntry(db: DatabaseSync, reference: string): OfficerQueueEntry | undefined {
  const item = db.prepare(`SELECT cases.reference, cases.created_at,
      EXISTS (SELECT 1 FROM approvals WHERE approvals.version_id = versions.id) AS approved
    FROM cases JOIN versions ON versions.id = (
      SELECT id FROM versions WHERE case_reference = cases.reference ORDER BY number DESC LIMIT 1
    ) WHERE cases.reference = ?`).get(reference);
  return item ? { reference: String(item.reference), createdAt: String(item.created_at), pending: !item.approved } : undefined;
}

export function renderOfficerQueue(req: IncomingMessage, res: ServerResponse, entries: OfficerQueueEntry[]): void {
  const t = words[locale(req)];
  const cases = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const links = cases.map((c) => `<li><a href="/workspace/officer/${encodeURIComponent(c.reference)}">${escape(c.reference)}</a></li>`).join("");
  const pending = cases.filter((c) => c.pending)
    .map((c) => `<li><a href="/workspace/officer/${encodeURIComponent(c.reference)}">${escape(c.reference)}</a> — ${t.requirements}</li>`).join("");
  page(req, res, 200, t.officer, `<section class="card"><h2>${t.queue}</h2>${pending ? `<ul>${pending}</ul>` : `<p>${t.empty}</p>`}</section>
    <section class="card"><h2>${t.assigned}</h2>${links ? `<ul>${links}</ul>` : `<p>${t.empty}</p>`}</section>`, "officer");
}

export type SupplierDraftEntry = { caseReference: string; version: string };

export function caseSupplierDrafts(db: DatabaseSync, reference: string, organisation: string): SupplierDraftEntry[] {
  return (db.prepare(`SELECT offer_version FROM offer_versions
    WHERE tender_id = ? AND supplier_org = ? AND status = 'draft' ORDER BY offer_version`).all(reference, organisation) as Row[])
    .filter((row) => /^[A-Za-z0-9-]+$/.test(String(row.offer_version)))
    .map((row) => ({ caseReference: reference, version: String(row.offer_version) }));
}

export function renderSupplierQueue(
  req: IncomingMessage, res: ServerResponse, entries: SupplierDraftEntry[], currentSme: "yes" | "no" | "unknown",
  fixtureRoutesAvailable: boolean,
): void {
  const t = words[locale(req)];
  const links = [...entries].sort((a, b) => a.caseReference.localeCompare(b.caseReference) || a.version.localeCompare(b.version))
    .map((row) => `<li><a href="/workspace/supplier/${escape(row.caseReference)}/${escape(row.version)}">${escape(row.caseReference)} — ${escape(row.version)}</a></li>`).join("");
  const smeLabel = currentSme === "yes" ? t.smeYes : currentSme === "no" ? t.smeNo : t.smeUnknown;
  page(req, res, 200, t.supplier, `<section class="card"><h2>${t.smeTitle}</h2><p>${t.smeNote}</p>
    <p>${t.status}: ${smeLabel}</p>${fixtureRoutesAvailable ? `<form method="post" action="/supplier/organisation/sme">
    <input type="hidden" name="return_to" value="supplier-workspace"><label>${t.smeTitle}
    <select name="status" required><option value="">${t.smeChoose}</option><option value="yes">${t.smeYes}</option>
    <option value="no">${t.smeNo}</option><option value="unknown">${t.smeUnknown}</option></select></label><button>${t.smeSave}</button></form>` : ""}</section>
    <section class="card"><h2>${t.offers}</h2>${links ? `<ul>${links}</ul>` : `<p>${t.empty}</p>`}</section>`, "supplier");
}

export async function handleWorkspace(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  permissions: Permissions | undefined, mayView: (user: string, reference: string) => boolean, fixtureRoutesAvailable: boolean,
  access?: PartitionedSupplierAccess,
): Promise<boolean> {
  const t = words[locale(req)];
  if (req.method === "POST" && url.pathname === "/workspace/language") {
    const values = await form(req), language = values.get("language"), back = values.get("return") ?? "";
    if (!["et", "en"].includes(language ?? "") || !/^\/workspace(?:\/[A-Za-z0-9/-]*)?$/.test(back)) {
      res.writeHead(400); res.end(); return true;
    }
    res.writeHead(303, { location: back, "set-cookie": `workspace_locale=${language}; SameSite=Strict; Path=/` }); res.end(); return true;
  }
  if (req.method === "GET" && url.pathname === "/workspace") {
    const entries = db.prepare("SELECT role, identity, display_name FROM workspace_entrypoints WHERE role IN ('officer', 'supplier') ORDER BY role").all() as Row[];
    page(req, res, 200, t.welcome, `<section class="card">${entries.map((entry) =>
      `<p><a href="/login?identity=${encodeURIComponent(entry.identity)}&amp;workspace=1">${entry.role === "officer" ? t.officerLogin : t.supplierLogin}${entry.display_name ? ` (${escape(entry.display_name)})` : ""}</a></p>`).join("")}</section>`, "visitor"); return true;
  }
  const audit = /^\/audit\/workspace-signatures\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && audit) {
    if (supplierIdentity(db, user)?.kind !== "auditor" || !activeAssignment(db, user, audit[1], "audit-limits")) {
      res.writeHead(403); res.end(); return true;
    }
    const signatures = db.prepare("SELECT tender_id, supplier_org, offer_version, content_hash, actor, mode, created_at FROM workspace_signatures WHERE tender_id = ? ORDER BY created_at").all(audit[1]);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ signatures })); return true;
  }
  if (!url.pathname.startsWith("/workspace/")) return false;
  const officer = /^\/workspace\/officer(?:\/([A-Z0-9-]+))?$/.exec(url.pathname);
  if (req.method === "GET" && officer) {
    if (!permissions?.view) { page(req, res, 403, t.denied, `<p><a href="/workspace">${t.welcome}</a></p>`, "visitor"); return true; }
    const reference = officer[1];
    if (!reference) {
      // Only cases this workspace can open are listed: those with requirements to show and a reference its routes accept.
      const cases = db.prepare("SELECT reference FROM cases WHERE EXISTS (SELECT 1 FROM versions WHERE versions.case_reference = cases.reference) ORDER BY created_at DESC")
        .all().filter((c) => /^[A-Z0-9-]+$/.test(String(c.reference)) && mayView(user, String(c.reference)))
        .flatMap((c) => {
          const entry = officerQueueEntry(db, String(c.reference));
          return entry ? [entry] : [];
        });
      renderOfficerQueue(req, res, cases); return true;
    }
    if (!mayView(user, reference)) { page(req, res, 403, t.denied, "", "officer"); return true; }
    const item = db.prepare("SELECT * FROM cases WHERE reference = ?").get(reference) as Row | undefined;
    const version = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(reference) as Row | undefined;
    if (!item || !version) { page(req, res, 404, t.missing, "", "officer"); return true; }
    const approved = !!db.prepare("SELECT 1 FROM approvals WHERE version_id = ?").get(version.id);
    const hidden = `<input type="hidden" name="workspace" value="1"><input type="hidden" name="version" value="${escape(version.id)}">`;
    page(req, res, 200, reference, `<p><a href="/workspace/officer">${t.back}</a></p><section class="card"><h2>${t.requirements}</h2>
      <p>${t.need}: ${escape(item.need)}</p><p>${t.version}: ${escape(version.id)}</p><p>${t.quantity}: ${escape(version.quantity)}</p>
      <p role="status"${focusOutcome(req, "saved", "approved")}>${t.status}: ${approved ? t.approved : t.draft}</p>
      ${permissions.edit ? `<form method="post" action="/cases/${reference}/edit">${hidden}<label>${t.correct} <input name="quantity" type="number" min="1" value="${escape(version.quantity)}" required></label><button>${t.save}</button></form>` : ""}
      ${permissions.approve && !approved ? `<form method="post" action="/cases/${reference}/approve">${hidden}<button>${t.approve}</button></form>` : ""}</section>
      ${fixtureRoutesAvailable && permissions.edit ? `<p><a href="/review-applications/page?case=${encodeURIComponent(reference)}">${t.reviews}</a></p>` : ""}`,
    "officer", undefined, fixtureRoutesAvailable ? { caseReference: reference, activity: "case-review" } : undefined); return true;
  }
  const supplier = /^\/workspace\/supplier(?:\/([A-Za-z0-9-]+)\/([A-Za-z0-9-]+)(\/sign|\/submit)?)?$/.exec(url.pathname);
  if (supplier) {
    const [, caseId, version, step] = supplier;
    const person = access ? partitionedSupplierIdentity(access, user, caseId ?? "") : supplierIdentity(db, user);
    if (person?.kind !== "representative") { page(req, res, 403, t.denied, `<p><a href="/workspace">${t.welcome}</a></p>`, "visitor"); return true; }
    const allowed = (action: string) => access ? !!partitionedSupplierIdentity(access, user, caseId ?? "")
      : authorization(db, user, caseId, action) === "allowed";
    const sign = step === "/sign";
    if (!caseId && req.method === "GET") {
      const rows = db.prepare("SELECT tender_id, offer_version FROM offer_versions WHERE supplier_org = ? AND status = 'draft' ORDER BY tender_id, offer_version").all(person.organisation) as Row[];
      const entries = rows.filter((row) => /^[A-Za-z0-9-]+$/.test(String(row.tender_id)) &&
        /^[A-Za-z0-9-]+$/.test(String(row.offer_version)) && authorization(db, user, row.tender_id, "view-case") === "allowed")
        .map((row) => ({ caseReference: String(row.tender_id), version: String(row.offer_version) }));
      renderSupplierQueue(req, res, entries, supplierSme(db, person.organisation).status, fixtureRoutesAvailable); return true;
    }
    if (!caseId || !allowed("view-case")) { page(req, res, 403, t.denied, "", "supplier"); return true; }
    const offer = db.prepare("SELECT * FROM offer_versions WHERE tender_id = ? AND supplier_org = ? AND offer_version = ?").get(caseId, person.organisation, version) as Row | undefined;
    if (!offer) { page(req, res, 404, t.missing, "", "supplier"); return true; }
    const path = `/workspace/supplier/${caseId}/${version}`;
    if (sign && req.method === "POST") {
      const values = await form(req);
      if (!allowed("submit-offer")) { page(req, res, 403, t.denied, "", "supplier"); return true; }
      if (offer.status !== "draft" || values.get("version") !== version || values.get("content_hash") !== hash(offer)) {
        page(req, res, 409, t.conflict, `<p><a href="${path}">${t.return}</a></p>`, "supplier", path); return true;
      }
      db.prepare("INSERT OR IGNORE INTO workspace_signatures VALUES (?, ?, ?, ?, ?, 'simulated', ?)").run(caseId, person.organisation, version, hash(offer), user, new Date().toISOString());
      res.writeHead(303, { location: path, "set-cookie": outcomeCookie("signed") }); res.end(); return true;
    }
    if (step === "/submit" && req.method === "POST") {
      const values = await form(req);
      if (!allowed("submit-offer")) { page(req, res, 403, t.denied, "", "supplier"); return true; }
      const signedHash = values.get("content_hash") ?? "";
      const signature = db.prepare(`SELECT 1 FROM workspace_signatures WHERE tender_id = ? AND supplier_org = ? AND offer_version = ?
        AND content_hash = ? AND actor = ?`).get(caseId, person.organisation, version, signedHash, user);
      if (signedHash !== hash(offer) || !signature) {
        page(req, res, 409, t.notSigned, `<p><a href="${path}">${t.return}</a></p>`, "supplier", path); return true;
      }
      const actionId = values.get("action_id") ?? "";
      if (values.has("sme_status")) {
        const recorded = recordResponseSme(db, caseId, person.organisation, actionId, values.get("sme_status") ?? "", user);
        if (recorded === "invalid" || recorded === "conflict") {
          page(req, res, recorded === "invalid" ? 400 : 409, recorded === "invalid" ? t.smeInvalid : t.smeConflict,
            `<p><a href="${path}">${t.return}</a></p>`, "supplier", path); return true;
        }
      }
      completeOfferAction(db, res, recordOfferAction(db, caseId, person.organisation, user, new URLSearchParams({
        action_id: actionId, action: "submit", offer_version: version, signed_version: values.get("version") ?? "",
        evidence_ids: values.getAll("evidence_id").join(","), amount_eur: String(offer.amount_eur),
        confidential_content: String(offer.content),
      }), simulatedSecondaryConfirmation()), (response, result) => {
        if (result.status >= 400) page(req, response, 409, t.conflict, `<p><a href="${path}">${t.return}</a></p>`, "supplier", path);
        else redirect(response, `${path}?action=${encodeURIComponent(actionId)}`);
      });
      return true;
    }
    if (!step && req.method === "GET") {
      recordScopedOfferView(db, access, user, person.organisation, caseId, "allowed", `offers-of:${offer.supplier_org}`);
      const signed = !!db.prepare("SELECT 1 FROM workspace_signatures WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND content_hash = ? AND actor = ?").get(caseId, person.organisation, version, hash(offer), user);
      const mayAct = allowed("submit-offer");
      const attempts = db.prepare(`SELECT action_id, status, reason FROM offer_submissions WHERE tender_id = ? AND supplier_org = ?
        AND offer_version = ? AND action_kind = 'submit' ORDER BY created_at DESC, action_id DESC`).all(caseId, person.organisation, version) as Row[];
      const shown = attempts.find((a) => a.action_id === url.searchParams.get("action")) ?? attempts[0];
      const outcome = (a: Row) => a.status === "accepted" ? t.accepted : a.status === "retryable-failure" ? t.retryable
        : a.status === "pending-confirmation" ? t.pendingConfirmation : `${t.rejected} (${escape(a.reason)})`;
      const confirmation = offerConfirmationPolicy().kind;
      const evidence = db.prepare("SELECT evidence_id, content, available FROM offer_evidence WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? ORDER BY evidence_id")
        .all(caseId, person.organisation, version) as Row[];
      const submitForm = offer.status === "draft" && signed && mayAct ? `<form method="post" action="${path}/submit">
        <input type="hidden" name="action_id" value="portal-${randomUUID()}"><input type="hidden" name="version" value="${escape(version)}">
        <input type="hidden" name="content_hash" value="${hash(offer)}"><fieldset><legend>${t.evidence}</legend>
        ${evidence.map((e) => e.available
          ? `<label><input type="checkbox" name="evidence_id" value="${escape(e.evidence_id)}" checked> ${escape(e.evidence_id)} — ${escape(e.content)}</label>`
          : `<p>${escape(e.evidence_id)} — ${t.unavailable}</p>`).join("")}</fieldset>
        <label>${t.smeResponse}<select name="sme_status" required><option value="">${t.smeChoose}</option>
        <option value="yes">${t.smeYes}</option><option value="no">${t.smeNo}</option><option value="unknown">${t.smeUnknown}</option></select></label>
        <button>${t.submit}</button></form>` : "";
      const effortComplete = db.prepare("SELECT 1 FROM effort_completeness WHERE case_reference = ? AND subject = ?")
        .get(caseId, person.organisation);
      const effortSurvey = fixtureRoutesAvailable && shown?.status === "accepted" && !effortComplete
        ? effortPrompt(caseId, person.organisation, "response-submission", {
          title: t.effortTitle, question: t.effortQuestion, hours: t.effortHours, submit: t.effortSubmit,
          saved: t.effortSaved, failed: t.effortFailed,
        }) : "";
      page(req, res, 200, t.offer, `<p><a href="/workspace/supplier">${t.back}</a></p><section class="card">
        <p>${t.cases}: ${escape(caseId)}</p><p>${t.version}: ${escape(version)}</p><p>${t.status}: ${offer.status === "draft" ? t.draft : offer.status === "accepted" ? t.accepted : escape(offer.status)}</p>
        <p>${t.content}: ${escape(offer.content)}</p><p>${t.amount}: ${escape(offer.amount_eur)} EUR</p><p><strong>${t.disclaimer}</strong></p>
        <p>${confirmation === "geo-secondary" ? t.confirmationNoticeGeo : confirmation === "single-region" ? t.confirmationNoticeSingle : t.confirmationNotice}</p>
        ${signed ? `<p role="status"${focusOutcome(req, "signed")}>${t.signed}: ${escape(version)}</p>` : ""}
        ${shown ? `<p role="status"${url.searchParams.has("action") ? FOCUSED : ""}>${t.submission}: ${outcome(shown)} — ${escape(shown.action_id)}</p>` : ""}
        ${attempts.length > 1 ? `<ul>${attempts.filter((a) => a !== shown).map((a) => `<li>${outcome(a)} — ${escape(a.action_id)}</li>`).join("")}</ul>` : ""}
        ${offer.status === "draft" && !signed && mayAct ? `<form method="post" action="${path}/sign"><input type="hidden" name="version" value="${escape(version)}"><input type="hidden" name="content_hash" value="${hash(offer)}"><button>${t.sign}</button></form>` : ""}
        ${submitForm}</section>${effortSurvey}`, "supplier", path,
      fixtureRoutesAvailable ? { caseReference: caseId, activity: "response-preparation", responseReference: version } : undefined); return true;
    }
  }
  page(req, res, 404, t.missing, "", "officer"); return true;
}
