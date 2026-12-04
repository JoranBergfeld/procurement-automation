# Bilingual review centre: local observations

The UI-080 officer and supplier contracts are drafts, not approved. The local
tests are implementation-authored, not independent evidence or a
model-driven journey. No competent independent language review or qualitative
design assessment was available. These checks do not replace a specialist
accessibility audit and do not establish WCAG, EN 301 549 or legal compliance.

## What was observed

On 2026-12-03, the local Chrome headless test used two fictional officer cases
and two assigned draft offers, one per language. It used Tab, Enter, the
language selector and keyboard input to correct and approve requirements and
simulate signing; it checked focused controls for an outline and exposed
accessible names on the visited pages. At a 640 × 900 CSS-pixel viewport (a
rough reflow proxy for 200% zoom from 1280 pixels, not an actual browser zoom
test), it checked for horizontal page overflow. The local product test checked
both scoped audit exports, stale versions/content, revoked signing authority,
and absence of a signing confirmation after a blocked attempt. The unsupported
`xx` language selection returned HTTP 400; it was not treated as a supported
journey. The signature record is local and not independent.

Later, for #93, the same keyboard test (run locally with headless Edge via
`CHROME_PATH`) also pressed `Esita pakkumus` / `Submit offer` after signing
and waited for the `Vastu võetud` / `Accepted` status message in each
language, checking accessible names (including the evidence checkboxes) and
horizontal overflow. Rejected, stale, unauthorised and simulated late
confirmation outcomes are covered by the local product test, not by the
browser test.

## Findings and barriers

| Role / language / fixture | Step and observation | Impact and status |
|---|---|---|
| Officer and supplier, ET/EN, all | The older `/` landing, `/cases`, `/access` administration and escalation pages remain predominantly English and outside the new `/workspace` flow. Case creation and assignment setup currently require those older pages. | A user starting there encounters untranslated controls; the bilingual journey depends on pre-provisioned fixtures. Non-serious barrier; not resolved across the legacy surfaces. |
| Officer, ET/EN, both cases | The review centre lists visible unapproved requirements in a shared case decision queue, but does not integrate the existing escalation queue, which remains a separate English surface. | Preferred review-centre direction is partial; navigating the broader workflow is inconsistent. Non-serious barrier. |
| Officer and supplier, ET/EN, both fixtures | A successful POST reloads the page and the status appears in the document; focus is not moved to the confirmation and a screen reader announcement after navigation has not been verified. | Confirmation may be missed; assistive-technology testing and focus management are needed. Non-serious potential barrier, not a pass. |
| Officer and supplier, ET/EN, both fixtures | Conflict pages contain a recovery link, but focus is not automatically moved to the error. Browser-native invalid-input messages depend on browser locale. | Error recovery and language consistency with assistive technology remain unverified. Non-serious potential barrier. |

These are limited observations, not an exhaustive barrier inventory. Contrast,
actual 200% browser zoom, screen readers, alternative input, mobile, forced
colours, accessible documents, and other procurement workflows were not
assessed. The simple blue-and-white responsive layout and horizontal navigation
are inspired by the selected Veera/e-Gov review-centre direction; they do not
use or assert conformance to the full Veera component library. User-entered
fictional content is not translated. Evidence screenshots and protected
independent observer/audit captures are unavailable. No claim is made that an
inaccessible or incomplete essential action succeeded.
