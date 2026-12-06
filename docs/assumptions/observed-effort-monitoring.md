# Observed-effort monitoring

**Status:** Conditional synthetic implementation; real-user collection is not
approved. Supports the draft amendment in [Campaign measurement and
reporting](../decisions/campaign-measurement-and-reporting.md) for
[#147](https://github.com/JoranBergfeld/procurement-automation/issues/147).

## Assumptions and unknowns

### Focused workspace time is a limited activity signal

**Status:** Conditional; it is not total human effort.

When explicitly enabled for a synthetic exercise, the client accumulates time
only while its page is visible, focused and recently active, with a 60-second
idle cutoff. It sends intervals capped at 60 seconds and records no keystrokes
or page content. The server associates each interval with the authenticated
actor, case, activity and, for suppliers, the response version. Capture is
off by default in every environment; the opt-in flag does not verify that a
user is synthetic or establish approval for monitoring.

**Inference:** Time spent in other tools, away from the focused page, or during
longer pauses is not represented. Active workspace time therefore cannot be
treated as total effort or as a replacement for self-reported effort.

**Impact if false:** Comparing the two signals as equivalent measures would
misstate effort and could produce misleading productivity conclusions.

### Real-user monitoring prerequisites remain unresolved

**Status:** Unverified; not a legal conclusion or approval.

No lawful basis, employee-monitoring classification, retention period or
approved privacy notice has been established for real-user collection. The
synthetic interface contains a warning that these require owner and legal
approval; that warning is not the final notice and does not establish a lawful
basis.

**Impact if false:** Real-user collection without the required assessment and
controls could be unlawful or otherwise inappropriate. Keep real-user
monitoring disabled until the accountable owner and legal/privacy reviewer
approve the specific purpose, data flow, notice, retention and safeguards.

**Validation owner:** Repository owner and legal/privacy reviewer, to be
identified.
**Trigger:** Before any real-user deployment or collection, and after any
material change to the tracking or data flow.

### Simulated award signature is only a provisional prompt point

**Status:** Conditional product limitation, pending owner ratification.

There is no real case-close transition. The buyer prompt currently appears
after the latest simulated award signature; that signature is explicitly
legally invalid and does not prove a case is closed.

**Impact if false:** A real buyer may be asked too early or too late, and the
result may not represent effort through the intended case-close point.

**Validation owner:** Repository owner and product owner, to be identified.
**Trigger:** Before the prompt is adapted for real users or a real close event
is introduced.

## Sources

- [#147](https://github.com/JoranBergfeld/procurement-automation/issues/147)
- [#54](https://github.com/JoranBergfeld/procurement-automation/issues/54)
- [Campaign measurement and reporting](../decisions/campaign-measurement-and-reporting.md)
- [Personal-data release gate](../decisions/personal-data-release-gate.md)
