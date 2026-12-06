# Product measurement context and SME declarations

**Status:** Synthetic implementation under delegation for [#150](https://github.com/JoranBergfeld/procurement-automation/issues/150), pending owner ratification. It does not approve real-user operation or establish a legal SME determination.

## Context and decision

Campaign labels previously supplied workflow, buyer context, competitiveness and SME status. To exercise measurement from product state instead:

- Record each supplier organisation's `yes`, `no` or `unknown` SME self-declaration with its actor, source, method and recording time. A supplier representative or administrator can declare it. A representative authorised to submit can separately reconfirm a status for a specific offer action. The supplier portal asks for a reconfirmation; older clients that omit one remain `unknown`.
- Keep register-check results separate from self-declarations. The injectable business-register adapter can record a `match`, `mismatch` or `inconclusive` result, source, method, check time, actor and declaration checked. A later declaration makes the earlier check explicitly inapplicable to the current declaration. The default adapter returns unavailable; no live register connection or data agreement has been established.
- Snapshot procedure, workflow, buying entity context and competitiveness with provenance when a case is created. Derive workflow from the selected or known notice procedure, buyer context from an officer's buying-entity profile or a known notice fact, and competition only from an unambiguous procedure or an explicit officer declaration. Contradictions are rejected; unsupported and ambiguous facts remain unknown. The mapping is a synthetic measurement convention, not a legal classification.
- Group campaign reports by the recorded case context and join each accepted submission to its response-specific reconfirmation. Ignore contradictory campaign labels for these fields; do not backfill legacy images. A known SME bid makes participation known even if another bidder is unknown; otherwise an unknown bidder makes participation unknown. Unknown is never counted as `no`. A report's SME status is a self-declaration, not an assertion that the register verified it.
- Retain the manifest's unit type only when the case has none. Publication applicability, run status and fixture joins remain declared campaign inputs. Agent-arm comparison uses recorded assignments and activity screening; the external-baseline adapter still labels its agent-assistance input as declared. Separate external-baseline matching dimensions use their explicitly labelled supplemental input; product procedure and buyer types are not automatically equated to public-source codes.

## Consequences and outstanding work

The adapter records accepted responses available at the report cutoff, including delayed acceptance, and the latest accepted response available for each bidder. Observed-effort coverage uses the same case and response cutoff. Case creation snapshots are not updated by later changes. Agent, guardrail, audit and incident summaries still describe full exported images, not historical snapshots at an earlier `asOf`.

The existing campaign composes a need case, an offer tender and a separate seeded review tender; its awards do not evaluate the same offers as its submission stage. The supplier-agent journey does not automatically reconfirm SME status, and its representative may lack `submit-offer` authority. Those submissions remain unknown until an authorised representative confirms them. Earlier campaign exports lack the new product fields; existing published figures are historical and cannot be relabelled as product-backed without new evidence.

This is synthetic-only work. The workspace remains a SQLite image checkpoint, not the [real-use ledger target](system-of-record-real-use.md). The [personal-data release gate](personal-data-release-gate.md), real SME criteria and authority, register integration and lawful access, buyer mapping, end-to-end single-case journey, deployed evidence and owner acceptance remain open. No live register result, compliance conclusion or owner approval is claimed.

## Sources

- [#150](https://github.com/JoranBergfeld/procurement-automation/issues/150), [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13), [campaign measurement and reporting](campaign-measurement-and-reporting.md).
- [Product measurement assumptions](../assumptions/product-measurement-context.md), [public-data no-agent baseline](public-data-no-agent-baseline.md).
