// Human-readable rendering of the audit evidence export; the JSON export stays the source of truth.
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const label = (key: string) => esc(key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
const isPlain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function cell(value: unknown, depth: number): string {
  if (value === null || value === undefined || value === "") return `<span style="color:#829ab1">—</span>`;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return esc(value);
  if (typeof value === "string") {
    if (/^\{.*\}$|^\[.*\]$/s.test(value)) { try { return cell(JSON.parse(value), depth); } catch { /* plain text */ } }
    return esc(value);
  }
  if (Array.isArray(value)) {
    if (!value.length) return `<span style="color:#829ab1">None recorded</span>`;
    if (value.every(isPlain)) {
      const keys = [...new Set(value.flatMap((row) => Object.keys(row)))];
      return `<table><thead><tr>${keys.map((k) => `<th>${label(k)}</th>`).join("")}</tr></thead><tbody>${value.map((row) =>
        `<tr>${keys.map((k) => `<td>${cell(row[k], depth + 1)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    }
    return value.map((v) => cell(v, depth + 1)).join(", ");
  }
  if (isPlain(value)) {
    const entries = Object.entries(value);
    if (!entries.length) return `<span style="color:#829ab1">None recorded</span>`;
    return `<table>${entries.map(([k, v]) => `<tr><th style="width:${depth ? 30 : 25}%">${label(k)}</th><td>${cell(v, depth + 1)}</td></tr>`).join("")}</table>`;
  }
  return esc(value);
}

export function auditEvidenceHtml(reference: string, evidence: Record<string, unknown>) {
  const creation = (evidence.case as { creation?: Record<string, unknown> } | undefined)?.creation ?? {};
  const requirements = (evidence.requirements ?? {}) as Record<string, unknown>;
  const summary = [["Case", reference], ["Need", creation.need], ["Created by", creation.actor_id], ["Created at", creation.created_at],
    ["Requirements status", requirements.status]];
  const sections = Object.entries(evidence).map(([section, value]) => isPlain(value)
    ? `<h2>${label(section)}</h2>${Object.entries(value).map(([part, v]) => `<h3>${label(part)}</h3>${cell(v, 1)}`).join("")}`
    : `<h2>${label(section)}</h2>${cell(value, 1)}`).join("");
  return `<p><a href="/audit/cases">← Assigned cases</a> · <a href="/audit/cases/${encodeURIComponent(reference)}?format=json">Download evidence (JSON)</a></p>
    <ul>${summary.map(([k, v]) => `<li><span style="color:#627d98;font-size:.8rem">${esc(k)}</span><br><strong>${cell(v, 1)}</strong></li>`).join("")}</ul>
    ${sections}`;
}

export const wantsHtml = (accept: string | undefined, url: URL) =>
  url.searchParams.get("format") !== "json" && String(accept ?? "").includes("text/html");
